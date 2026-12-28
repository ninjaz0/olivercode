import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import {
  type EnginePort,
  type Service,
  ServiceError,
  type Task,
  type TerminalAction,
  type TerminalApi,
  type TerminalInfo,
} from "@olivercode/contracts";
import { type IPty, spawn } from "node-pty";
import { type StopJob, windowsJob } from "../../launcher/job.ts";
import { networkEnvironment, terminalEnvironment } from "../../launcher/proxy.ts";
import { ActionPlans, actionShell, candidates, validCommand } from "./actions.ts";
import { conptyStartup } from "./conpty.ts";
import { History } from "./history.ts";
import { type LoginCommand, loginPlan } from "./login.ts";
import { OutputFilter, Replay } from "./output.ts";
import { availableShells, chooseShell, loginShell, type Shell } from "./shells.ts";
import { endTree } from "./tree.ts";
import { LocalPages } from "./urls.ts";

type Terminals = Service<typeof TerminalApi>;
type Listener = Parameters<Terminals["subscribe"]>[0];

export { loginShell };
export interface TerminalOptions {
  isTrusted: (realProjectDir: string) => boolean | Promise<boolean>;
  shell?: Shell;
  demo?: boolean;
  dataDir?: string;
  tasks?: Task[];
  engine?: EnginePort;
  defaults?: () => TerminalAction[];
  loginCommand?: (agentId: string) => LoginCommand | undefined | Promise<LoginCommand | undefined>;
}
function directory(path: string) {
  if (!isAbsolute(path) || path.includes("\0") || path.split(/[\\/]/).includes(".."))
    throw new ServiceError("unsafe_path");
  if (process.platform === "win32") {
    path = path
      .replaceAll("/", "\\")
      .replace(/^\\\\\?\\UNC\\/i, "\\\\")
      .replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
    if (!/^(?:[a-z]:\\|\\\\[^.?#\\][^\\]*\\[^\\]+)/i.test(path))
      throw new ServiceError("unsafe_path");
    path = win32.toNamespacedPath(path);
  }
  try {
    const cwd = realpathSync.native(path);
    const id = lstatSync(cwd, { bigint: true });
    if (!id.isDirectory()) throw new Error();
    return { cwd, dev: id.dev, ino: id.ino };
  } catch {
    throw new ServiceError("folder_missing");
  }
}
type Root = ReturnType<typeof directory>;
function same(a: Root, b: Root) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    (a.cwd === b.cwd ||
      (process.platform === "win32" && a.cwd.toLowerCase() === b.cwd.toLowerCase()))
  );
}

interface Session {
  info: TerminalInfo;
  root: Root;
  child: IPty;
  stopJob?: StopJob;
  startup?: ReturnType<typeof conptyStartup>;
  history: Replay;
  flush: () => void;
  pages?: LocalPages;
  timeout?: NodeJS.Timeout;
  cleanup?: Promise<void>;
  exit: Promise<void>;
  closing?: Promise<{ ok: true }>;
  inputs: Promise<unknown>;
}

export function createTerminals(options: TerminalOptions): Terminals & {
  activeActions(): {
    kind: "action";
    pid: number;
    taskId?: string;
    checkId: string;
    title: string;
    stop(): Promise<void>;
  }[];
} {
  const sessions = new Map<string, Session>();
  const tasks = new Map(options.tasks?.map((t) => [t.taskId, t]));
  const plans = new ActionPlans();
  const records = new History(options.dataDir, tasks);
  const taskFor = (taskId: string, projectDir: string) => {
    const task = tasks.get(taskId);
    if (
      !task ||
      task.sideOf ||
      task.workDir !== projectDir ||
      (task.workspace.kind === "copy" && task.workspace.state !== "ready")
    )
      throw new ServiceError("task_changed");
    return task;
  };
  async function checkedTask(taskId: string, projectDir: string) {
    taskFor(taskId, projectDir);
    await trusted(directory(projectDir));
    return taskFor(taskId, projectDir);
  }
  const opening = new Map<
    string,
    symbol | { agentId: string; result: Promise<TerminalInfo>; cancel: () => void }
  >();
  const signingIn = new Map<string, Promise<TerminalInfo>>();
  const listeners = new Set<Listener>();
  let closed = false;
  const emit = (event: Parameters<Listener>[0]) => {
    // A window can disappear while the PTY is flushing its final output.
    // A failed notification must not prevent teardown of a sign-in process.
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        listeners.delete(listener);
      }
    }
  };
  const available = () => {
    if (closed) throw new ServiceError("closed");
  };
  const trusted = async (root: Root) => {
    if (!(await options.isTrusted(root.cwd))) throw new ServiceError("not_trusted");
    if (!same(root, directory(root.cwd))) throw new ServiceError("unsafe_path");
    available();
  };
  const get = (id: string, instance?: string) => {
    const session = sessions.get(id);
    if (!session) throw new ServiceError("terminal_missing");
    if (instance && instance !== session.info.instance) throw new ServiceError("terminal_replaced");
    return session;
  };
  function cleanup(session: Session) {
    if (!session.info.loginAgentId) return;
    clearTimeout(session.timeout);
    session.history.forget();
    session.cleanup ??= (async () => {
      const { root } = session;
      if (!lstatSync(root.cwd, { throwIfNoEntry: false })) return;
      if (!same(root, directory(root.cwd))) throw new ServiceError("unsafe_path");
      await rm(root.cwd, { recursive: true, force: true, maxRetries: 5 });
    })().catch((error) => {
      // A later close or replacement can retry once the directory is available.
      session.cleanup = undefined;
      throw error;
    });
    return session.cleanup;
  }
  function attach(child: IPty, root: Root, info: TerminalInfo, stopJob?: StopJob, url?: string) {
    const { terminalId, instance } = info;
    const login = !!info.loginAgentId;
    const filter = new OutputFilter(login);
    const history = new Replay();
    let pending = "";
    let timer: NodeJS.Timeout | undefined;
    const update = (changes: Partial<TerminalInfo>) => {
      session.info = { ...session.info, ...changes };
      // A sign-in closed by the service has a single "closed" notification.
      // Only a natural exit should trigger the view's exit-status handler.
      if (!login || !session.closing) emit({ type: "terminal", terminal: session.info });
    };
    const pages = login
      ? undefined
      : new LocalPages(
          (urls, services) => {
            if (JSON.stringify(services) !== JSON.stringify(session.info.services ?? []))
              update({ urls, services });
          },
          { pid: child.pid, action: !!info.actionId, url },
        );
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      const data = pending;
      pending = "";
      if (!data) return;
      history.append(data);
      records.append(info, data);
      pages?.observe(data);
      emit({ type: "output", terminalId, instance, seq: history.seq, data });
    };
    const exit = Promise.withResolvers<void>();
    const session: Session = {
      child,
      stopJob,
      startup:
        process.platform === "win32"
          ? conptyStartup((reply) => {
              if (reply === "\x1b[1;1R") filter.answeredStartupCursor();
              child.write(reply);
            })
          : undefined,
      info,
      root,
      history,
      pages,
      flush,
      exit: exit.promise,
      inputs: Promise.resolve(),
    };
    sessions.set(terminalId, session);
    if (login) {
      session.timeout = setTimeout(() => {
        void close(session).catch(() => {});
      }, 10 * 60_000);
      session.timeout.unref();
    }
    let resume: NodeJS.Timeout | undefined;
    let burst = 0;
    let since = performance.now();
    const data = child.onData((raw) => {
      // Backpressure reaches the producer through the PTY, before a pipe can
      // flood the desktop IPC queue with thousands of large strings.
      const now = performance.now();
      if (now - since >= 16) {
        burst = 0;
        since = now;
      }
      burst += raw.length;
      if (burst >= 96 * 1024 && !resume) {
        child.pause();
        resume = setTimeout(() => {
          resume = undefined;
          child.resume();
        }, 16);
      }
      session.startup?.receive(raw);
      pending += filter.push(raw);
      if (pending.length >= 32768) flush();
      else if (pending) timer ??= setTimeout(flush, 16);
    });
    const end = child.onExit(({ exitCode }) => {
      session.startup?.finish();
      clearTimeout(resume);
      data.dispose();
      end.dispose();
      filter.clear();
      flush();
      records.append(info, "", true);
      pages?.close();
      // The view may still display exit status. Retain no sign-in output.
      void cleanup(session)?.catch(() => {});
      exit.resolve();
      update({ running: false, exitCode, urls: [], services: [] });
    });
    emit({ type: "terminal", terminal: info });
    return session;
  }
  function close(session: Session) {
    session.startup?.finish();
    if (session.info.loginAgentId) session.history.forget();
    session.closing ??= (async () => {
      if (session.info.running)
        await endTree(
          session.child.pid,
          () => !session.info.running,
          session.exit,
          session.stopJob,
        );
      session.pages?.close();
      session.flush();
      await cleanup(session);
      sessions.delete(session.info.terminalId);
      emit({
        type: "closed",
        terminalId: session.info.terminalId,
        instance: session.info.instance,
      });
      return { ok: true as const };
    })().catch(() => {
      session.closing = undefined;
      throw new ServiceError("tree_termination_failed");
    });
    return session.closing;
  }
  function running(session: Session) {
    available();
    if (!session.info.running || session.closing) throw new ServiceError("terminal_stopped");
  }
  async function start(
    {
      terminalId,
      projectDir,
      taskId,
      title,
      command,
      shellId,
      cols,
      rows,
    }: Parameters<Terminals["handlers"]["create"]>[0],
    approval?: ReturnType<ActionPlans["take"]>,
  ) {
    available();
    const root = directory(projectDir);
    if (sessions.has(terminalId) || opening.has(terminalId))
      throw new ServiceError("terminal_exists");
    const request = Symbol();
    opening.set(terminalId, request);
    let shell: Shell;
    try {
      shell = await chooseShell(options.shell ?? loginShell(), shellId, !!options.demo);
      await trusted(root);
      if (approval) {
        const { action } = approval.plan;
        const task = taskFor(approval.taskId, projectDir);
        await plans.prepare(
          task,
          root,
          action.actionId,
          options.engine,
          options.defaults,
          approval,
        );
        plans.check(approval);
        if (taskFor(task.taskId, projectDir).projectDir !== task.projectDir)
          throw new ServiceError("task_changed");
        if (
          [...sessions.values()].some(
            (s) =>
              s.info.taskId === taskId && s.info.actionId === action.actionId && s.info.running,
          )
        )
          throw new ServiceError("action_running");
        shell = actionShell(options.shell ?? loginShell(), action.command);
      }
      available();
      if (opening.get(terminalId) !== request) throw new ServiceError("terminal_stopped");
    } finally {
      if (opening.get(terminalId) === request) opening.delete(terminalId);
    }
    if (taskId && options.engine) taskFor(taskId, projectDir);
    if (command && !validCommand(command)) throw new ServiceError("invalid_command");
    const info: TerminalInfo = {
      terminalId,
      instance: randomUUID(),
      shellId,
      actionId: approval?.plan.action.actionId,
      stopOnSettle: approval?.plan.action.stopOnSettle,
      projectDir,
      taskId,
      title: (title?.trim() || command || "终端")
        .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
        .slice(0, 120),
      command,
      running: true,
      startedAt: Date.now(),
      urls: [],
    };
    let child: IPty;
    let stopJob: StopJob | undefined;
    try {
      if (!same(root, directory(projectDir))) throw new Error();
      const job = windowsJob(shell.file, shell.args);
      stopJob = job?.stop;
      child = spawn(job?.file ?? shell.file, job?.args ?? shell.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd: root.cwd,
        env: terminalEnvironment(shell.env ?? process.env),
        useConpty: true,
      });
    } catch {
      throw new ServiceError("terminal_start_failed");
    }
    const session = attach(child, root, info, stopJob, approval?.plan.action.previewUrl);
    if (command && !approval) {
      if (session.startup) {
        await session.startup.ready;
        running(session);
      }
      try {
        child.write(`${command}\r`);
      } catch {
        await close(session);
        throw new ServiceError("terminal_input_failed");
      }
    }
    return info;
  }
  const unsubscribe = options.engine?.subscribe((event) => {
    if (event.type !== "task" && event.type !== "task_deleted") return;
    const task = event.type === "task" ? event.task : undefined;
    const id = event.type === "task" ? event.task.taskId : event.taskId;
    const old = tasks.get(id);
    if (task) tasks.set(id, task);
    else tasks.delete(id);
    const removed =
      !task ||
      (old && old.workDir !== task.workDir) ||
      (task.workspace.kind === "copy" && task.workspace.state === "removed");
    const settled = old?.box !== task?.box && (task?.box === "settled" || task?.box === "archived");
    if (removed || settled) plans.cancel(id);
    if (removed) records.deleted(id);
    if (removed || settled) {
      for (const session of sessions.values()) {
        if (
          session.info.taskId === id &&
          (removed || session.info.stopOnSettle || !session.info.running)
        )
          void close(session).catch(() => {});
      }
    }
  });
  return {
    // Only a dedicated project action has a known title and lifetime.
    // Never expose interactive or sign-in terminals to the health view.
    activeActions() {
      return [...sessions.values()].flatMap((session) => {
        const { info, child } = session;
        if (
          !info.actionId ||
          !info.instance ||
          info.loginAgentId ||
          !info.running ||
          session.closing
        )
          return [];
        return [
          {
            kind: "action" as const,
            pid: child.pid,
            taskId: info.taskId,
            checkId: info.instance,
            title: info.title,
            async stop() {
              if (get(info.terminalId, info.instance) !== session)
                throw new ServiceError("terminal_replaced");
              running(session);
              await close(session);
            },
          },
        ];
      });
    },
    handlers: {
      async stopService({ terminalId, instance, stopId }) {
        const session = get(terminalId, instance);
        running(session);
        await trusted(session.root);
        if (!session.info.actionId || !(await session.pages?.canStop(stopId)))
          throw new ServiceError("service_changed");
        running(session);
        return close(session);
      },
      async history({ taskId, projectDir }) {
        await checkedTask(taskId, projectDir);
        return records.read(taskId, projectDir);
      },
      async keepHistory({ taskId, projectDir, enabled }) {
        await checkedTask(taskId, projectDir);
        records.set(taskId, projectDir, enabled);
        return { ok: true };
      },
      async shells() {
        available();
        const shells = await availableShells(options.shell?.env ?? process.env, !!options.demo);
        return { shells: [...shells.keys()] };
      },
      create: (input) => start(input),
      async candidates({ taskId, projectDir }) {
        await checkedTask(taskId, projectDir);
        return candidates(directory(projectDir).cwd);
      },
      async planAction({ taskId, projectDir, actionId }) {
        const task = await checkedTask(taskId, projectDir);
        return plans.prepare(
          task,
          directory(projectDir),
          actionId,
          options.engine,
          options.defaults,
        );
      },
      async runAction({ terminalId, planId, cols, rows }) {
        const approval = plans.take(planId);
        const { action, workDir } = approval.plan;
        return start(
          {
            terminalId,
            taskId: approval.taskId,
            projectDir: workDir,
            cols,
            rows,
            title: action.name,
            command: action.command,
          },
          approval,
        );
      },
      async login({ terminalId, agentId, cols, rows }) {
        available();
        const provide = options.loginCommand;
        if (!provide) throw new ServiceError("unsupported");
        const existing = sessions.get(terminalId);
        if (existing?.info.loginAgentId === agentId) {
          if (existing.closing) throw new ServiceError("terminal_stopped");
          return existing.info;
        }
        const pending = opening.get(terminalId);
        if (pending && typeof pending !== "symbol" && pending.agentId === agentId)
          return pending.result;
        if (pending || existing) throw new ServiceError("terminal_exists");

        // A reloaded page chooses a fresh ID. Reserve it before any await,
        // and serialize replacements per AI, including the previous teardown.
        const cancelled = Promise.withResolvers<undefined>();
        const check = () => {
          available();
          if (opening.get(terminalId) !== request) throw new ServiceError("terminal_stopped");
        };
        const start = async (): Promise<TerminalInfo> => {
          check();
          const old = [...sessions.values()].find((s) => s.info.loginAgentId === agentId);
          if (old) {
            await close(old);
            check();
          }
          let command: LoginCommand | undefined;
          try {
            command = await Promise.race([provide(agentId), cancelled.promise]);
          } catch {
            throw new ServiceError("terminal_start_failed");
          }
          check();
          if (!command) throw new ServiceError("unsupported");
          let cwd: string | undefined;
          let child: IPty;
          let stopJob: StopJob | undefined;
          let root: Root;
          try {
            const plan = loginPlan(command, process.platform);
            const parent = directory(command.cwdParent ?? tmpdir());
            cwd = mkdtempSync(join(parent.cwd, "login-"));
            root = directory(cwd);
            const job = windowsJob(plan.file, plan.args);
            stopJob = job?.stop;
            child = spawn(job?.file ?? plan.file, job?.args ?? plan.args, {
              name: "xterm-256color",
              cols,
              rows,
              cwd: root.cwd,
              env: networkEnvironment(plan.env),
              useConpty: true,
            });
          } catch {
            if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
            throw new ServiceError("terminal_start_failed");
          }
          return attach(
            child,
            root,
            {
              terminalId,
              loginAgentId: agentId,
              projectDir: root.cwd,
              title: "登录",
              running: true,
              startedAt: Date.now(),
              urls: [],
            },
            stopJob,
          ).info;
        };
        const previous = signingIn.get(agentId) ?? Promise.resolve();
        const result = previous.then(start, start);
        const request = { agentId, result, cancel: () => cancelled.resolve(undefined) };
        opening.set(terminalId, request);
        signingIn.set(agentId, result);
        try {
          return await result;
        } finally {
          if (opening.get(terminalId) === request) opening.delete(terminalId);
          if (signingIn.get(agentId) === result) signingIn.delete(agentId);
        }
      },
      async input({ terminalId, instance, data }) {
        const session = get(terminalId, instance);
        const queued = session.inputs
          .catch(() => {})
          .then(async () => {
            running(session);
            if (session.startup) await session.startup.ready;
            if (!session.info.loginAgentId) await trusted(session.root);
            running(session);
            try {
              session.child.write(data);
            } catch {
              throw new ServiceError("terminal_input_failed");
            }
            return { ok: true as const };
          });
        session.inputs = queued;
        return queued;
      },
      async resize({ terminalId, instance, cols, rows }) {
        const session = get(terminalId, instance);
        if (session.startup) await session.startup.ready;
        running(session);
        try {
          session.child.resize(cols, rows);
        } catch {
          throw new ServiceError("terminal_resize_failed");
        }
        return { ok: true };
      },
      async list({ projectDir }) {
        available();
        const root = projectDir ? directory(projectDir) : undefined;
        if (root) await trusted(root);
        const terminals: TerminalInfo[] = [];
        for (const session of sessions.values()) {
          if (session.info.loginAgentId || (root && !same(session.root, root))) continue;
          if (!root) {
            try {
              await trusted(session.root);
            } catch {
              continue;
            }
          }
          if (!session.closing) terminals.push(session.info);
        }
        return { terminals };
      },
      async replay({ terminalId, instance, after }) {
        const session = get(terminalId);
        available();
        if (!session.info.loginAgentId) await trusted(session.root);
        if (sessions.get(terminalId) !== session) throw new ServiceError("terminal_missing");
        session.flush();
        if (session.info.loginAgentId) {
          if (instance) throw new ServiceError("terminal_replaced");
          const replay = session.history.snapshot();
          session.history.forget();
          return replay;
        }
        const current = session.info.instance;
        const replaced = !!instance && current !== instance;
        const delta =
          !replaced && instance && after !== undefined ? session.history.since(after) : undefined;
        return {
          instance: current,
          kind: replaced ? "replaced" : delta ? "delta" : "snapshot",
          ...(delta ?? session.history.snapshot()),
        };
      },
      async close({ terminalId, instance }) {
        if (instance) return close(get(terminalId, instance));
        const pending = opening.get(terminalId);
        opening.delete(terminalId);
        if (pending && typeof pending !== "symbol") pending.cancel();
        const session = sessions.get(terminalId);
        return session ? close(session) : { ok: true };
      },
    },
    subscribe(listener) {
      available();
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed = true;
      unsubscribe?.();
      for (const pending of opening.values()) if (typeof pending !== "symbol") pending.cancel();
      const results = await Promise.allSettled([...sessions.values()].map(close));
      listeners.clear();
      records.close();
      if (results.some((r) => r.status === "rejected"))
        throw new ServiceError("tree_termination_failed");
    },
  };
}
