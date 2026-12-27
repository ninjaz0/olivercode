import { lstatSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import {
  type Service,
  ServiceError,
  type TerminalApi,
  type TerminalInfo,
} from "@olivercode/contracts";
import { type IPty, spawn } from "node-pty";
import { type StopJob, windowsJob } from "../../launcher/job.ts";
import { conptyStartup } from "./conpty.ts";
import { type LoginCommand, loginPlan } from "./login.ts";
import { OutputFilter, Replay } from "./output.ts";
import { endTree, systemTool } from "./tree.ts";
import { LocalPages } from "./urls.ts";

type Terminals = Service<typeof TerminalApi>;
type Listener = Parameters<Terminals["subscribe"]>[0];
interface Shell {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}
export interface TerminalOptions {
  isTrusted: (realProjectDir: string) => boolean | Promise<boolean>;
  shell?: Shell;
  loginCommand?: (agentId: string) => LoginCommand | undefined | Promise<LoginCommand | undefined>;
}
export function loginShell(platform: NodeJS.Platform = process.platform): Shell {
  if (platform === "win32")
    return { file: systemTool("WindowsPowerShell\\v1.0\\powershell.exe"), args: ["-NoLogo"] };
  return {
    file: userInfo().shell || process.env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
    args: ["-l"],
  };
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

export function createTerminals(options: TerminalOptions): Terminals {
  const sessions = new Map<string, Session>();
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
  const get = (id: string) => {
    const session = sessions.get(id);
    if (!session) throw new ServiceError("terminal_missing");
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
  function attach(child: IPty, root: Root, info: TerminalInfo, stopJob?: StopJob) {
    const { terminalId } = info;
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
      : new LocalPages((urls) => {
          if (urls.join() !== session.info.urls.join()) update({ urls });
        });
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      const data = pending;
      pending = "";
      if (!data) return;
      history.append(data);
      pages?.observe(data);
      emit({ type: "output", terminalId, seq: history.seq, data });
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
    const data = child.onData((raw) => {
      session.startup?.receive(raw);
      pending += filter.push(raw);
      if (pending.length >= 32768) flush();
      else if (pending) timer ??= setTimeout(flush, 16);
    });
    const end = child.onExit(({ exitCode }) => {
      session.startup?.finish();
      data.dispose();
      end.dispose();
      filter.clear();
      flush();
      pages?.close();
      // The view may still display exit status. Retain no sign-in output.
      void cleanup(session)?.catch(() => {});
      exit.resolve();
      update({ running: false, exitCode, urls: [] });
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
      emit({ type: "closed", terminalId: session.info.terminalId });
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
  return {
    handlers: {
      async create({ terminalId, projectDir, taskId, title, command, cols, rows }) {
        available();
        const root = directory(projectDir);
        if (sessions.has(terminalId) || opening.has(terminalId))
          throw new ServiceError("terminal_exists");
        const request = Symbol();
        opening.set(terminalId, request);
        try {
          await trusted(root);
          available();
          if (opening.get(terminalId) !== request) throw new ServiceError("terminal_stopped");
        } finally {
          if (opening.get(terminalId) === request) opening.delete(terminalId);
        }
        if (command && /[\p{Cc}\p{Bidi_Control}]/u.test(command))
          throw new ServiceError("invalid_command");
        const shell = options.shell ?? loginShell();
        if (!isAbsolute(shell.file)) throw new ServiceError("invalid_shell");
        const info: TerminalInfo = {
          terminalId,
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
            env: shell.env ?? process.env,
            useConpty: true,
          });
        } catch {
          throw new ServiceError("terminal_start_failed");
        }
        const session = attach(child, root, info, stopJob);
        if (command) {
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
              env: plan.env,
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
      async input({ terminalId, data }) {
        const session = get(terminalId);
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
      async resize({ terminalId, cols, rows }) {
        const session = get(terminalId);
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
      async replay({ terminalId }) {
        const session = get(terminalId);
        available();
        if (!session.info.loginAgentId) await trusted(session.root);
        if (sessions.get(terminalId) !== session) throw new ServiceError("terminal_missing");
        session.flush();
        const replay = session.history.snapshot();
        if (session.info.loginAgentId) session.history.forget();
        return replay;
      },
      async close({ terminalId }) {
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
      for (const pending of opening.values()) if (typeof pending !== "symbol") pending.cancel();
      const results = await Promise.allSettled([...sessions.values()].map(close));
      listeners.clear();
      if (results.some((r) => r.status === "rejected"))
        throw new ServiceError("tree_termination_failed");
    },
  };
}
