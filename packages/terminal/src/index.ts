import { lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, win32 } from "node:path";
import {
  type Service,
  ServiceError,
  type TerminalApi,
  type TerminalInfo,
} from "@olivercode/contracts";
import { type IPty, spawn } from "node-pty";
import { conptyStartup } from "./conpty.ts";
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
  startup?: ReturnType<typeof conptyStartup>;
  history: Replay;
  flush: () => void;
  pages: LocalPages;
  exit: Promise<void>;
  closing?: Promise<{ ok: true }>;
  inputs: Promise<unknown>;
}

export function createTerminals(options: TerminalOptions): Terminals {
  const sessions = new Map<string, Session>();
  const opening = new Map<string, symbol>();
  const listeners = new Set<Listener>();
  let closed = false;
  const emit = (event: Parameters<Listener>[0]) => {
    for (const l of listeners) l(event);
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
  function attach(child: IPty, root: Root, info: TerminalInfo) {
    const { terminalId } = info;
    const filter = new OutputFilter();
    const history = new Replay();
    let pending = "";
    let timer: NodeJS.Timeout | undefined;
    const update = (changes: Partial<TerminalInfo>) => {
      session.info = { ...session.info, ...changes };
      emit({ type: "terminal", terminal: session.info });
    };
    const pages = new LocalPages((urls) => {
      if (urls.join() !== session.info.urls.join()) update({ urls });
    });
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      const data = pending;
      pending = "";
      if (!data) return;
      history.append(data);
      pages.observe(data);
      emit({ type: "output", terminalId, seq: history.seq, data });
    };
    const exit = Promise.withResolvers<void>();
    const session: Session = {
      child,
      startup:
        process.platform === "win32" ? conptyStartup((reply) => child.write(reply)) : undefined,
      info,
      root,
      history,
      pages,
      flush,
      exit: exit.promise,
      inputs: Promise.resolve(),
    };
    sessions.set(terminalId, session);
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
      flush();
      pages.close();
      exit.resolve();
      update({ running: false, exitCode, urls: [] });
    });
    emit({ type: "terminal", terminal: info });
    return session;
  }
  function close(session: Session) {
    session.startup?.finish();
    session.closing ??= (async () => {
      if (session.info.running)
        await endTree(session.child.pid, () => !session.info.running, session.exit);
      session.pages.close();
      session.flush();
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
        try {
          if (!same(root, directory(projectDir))) throw new Error();
          child = spawn(shell.file, shell.args, {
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
        const session = attach(child, root, info);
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
      // The engine line replaces this with the real sign-in window.
      async login() {
        throw new ServiceError("not_implemented");
      },
      async input({ terminalId, data }) {
        const session = get(terminalId);
        const queued = session.inputs
          .catch(() => {})
          .then(async () => {
            running(session);
            if (session.startup) await session.startup.ready;
            await trusted(session.root);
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
          if (root && !same(session.root, root)) continue;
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
        await trusted(session.root);
        if (sessions.get(terminalId) !== session) throw new ServiceError("terminal_missing");
        session.flush();
        return session.history.snapshot();
      },
      async close({ terminalId }) {
        opening.delete(terminalId);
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
      const results = await Promise.allSettled([...sessions.values()].map(close));
      listeners.clear();
      if (results.some((r) => r.status === "rejected"))
        throw new ServiceError("tree_termination_failed");
    },
  };
}
