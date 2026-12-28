import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ToolDetails } from "@olivercode/contracts";
import { z } from "zod";
import { belongs, listeners } from "../../../terminal/src/listeners.ts";
import type { AgentSink } from "../port.ts";

export const asyncMeta = { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } };
export function supportsAsync(meta: unknown) {
  const air = z
    .object({
      jetbrains: z.object({
        air: z.object({
          version: z.number().int().positive(),
          capabilities: z.array(z.string()),
        }),
      }),
    })
    .safeParse(meta).data?.jetbrains.air;
  return !!air?.capabilities.includes("asyncTasks");
}

type Status = NonNullable<ToolDetails["backgroundCommand"]>;
const id = z.string().min(1);
const update = z.object({
  sessionUpdate: z.enum(["async_task_spawned", "async_task_progress", "async_task_state_update"]),
  asyncTaskId: id,
  taskType: z.string().optional(),
  name: z.string().optional(),
  toolCallId: id.optional(),
  canStop: z.boolean().optional(),
  state: z.enum(["running", "paused", "completed", "failed", "stopped"]).optional(),
  summary: z.string().optional(),
  outputFilePath: z.string().optional(),
});
type Shell = {
  toolCallId: string;
  title: string;
  status: Status;
  path?: string;
  readAt?: number;
  tail?: string;
  showingSummary?: boolean;
  stopping?: boolean;
  portHint?: number;
};
const active = (s: Shell) => ["running", "paused"].includes(s.status.state);

// A path in a notification is never a general file-reading capability. The CLI
// places the output of this session in its own per-user temporary directory.
export async function commandTail(path: string, sessionId: string, taskId: string, temp?: string) {
  if (!isAbsolute(path) || !/^[\w-]+$/.test(taskId) || !/^[\w-]+$/.test(sessionId)) return;
  const folder = process.platform === "win32" ? "claude" : `claude-${process.getuid?.()}`;
  const root = join(temp || (process.platform === "darwin" ? "/tmp" : tmpdir()), folder);
  const parts = relative(root, path).split(sep);
  if (
    parts.length !== 4 ||
    parts[0] === ".." ||
    parts[1] !== sessionId ||
    parts[2] !== "tasks" ||
    parts[3] !== `${taskId}.output`
  )
    return;
  const base = await realpath(join(root, ".."));
  if ((await realpath(path)) !== join(base, folder, ...parts)) return;
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()))
      return;
    const buf = Buffer.alloc(Math.min(stat.size, 128 * 1024));
    const { bytesRead } = await file.read(buf, 0, buf.length, stat.size - buf.length);
    return buf.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export function terminalOutput(meta: unknown, toolCallId: string) {
  const block = z.object({ terminal_id: z.literal(toolCallId), data: z.string() });
  const data = z
    .object({ terminal_output: block.optional(), terminal_output_delta: block.optional() })
    .safeParse(meta).data;
  if (data?.terminal_output) return { text: data.terminal_output.data, append: false };
  if (data?.terminal_output_delta) return { text: data.terminal_output_delta.data, append: true };
}

export class BackgroundCommands {
  private tasks = new Map<string, Shell>();
  private streams = new Set<string>();
  private done?: () => void;
  private fail?: (error: unknown) => void;
  private timer?: NodeJS.Timeout;
  private probe?: NodeJS.Timeout;
  private root?: number;
  private before?: Promise<Set<string>>;
  private scanning = false;
  private endedTurns = new Set<string>();
  private promptReady = false;
  private turns = new Set<string>();
  failed = false;
  private starting = 0;
  private quietUntil = 0;
  private followup = false;
  private waiting = false;
  private released = false;
  private emit: AgentSink;
  private changed: (call: string, title: string, state: Status) => void;
  constructor(emit: AgentSink, changed: (call: string, title: string, state: Status) => void) {
    this.emit = emit;
    this.changed = changed;
  }
  // Take a baseline before sending the prompt. Don't
  // count an existing MCP server on a different branch of the same tree.
  prepare(pid?: number) {
    if (!pid || this.before) return;
    this.root = pid;
    this.before = listeners().then(
      ({ listeners, parents }) =>
        new Set(
          listeners.filter((l) => belongs(l.pid, pid, parents)).map((l) => `${l.pid}:${l.port}`),
        ),
    );
  }
  get open() {
    return [...this.tasks.values()].some(active);
  }
  get(call: string) {
    return [...this.tasks.values()].find((s) => s.toolCallId === call);
  }
  // A state summary is a fallback. It may arrive between the last two
  // terminal packets, and must never replace their contents.
  output(call: string, data: { text: string; append: boolean }) {
    const task = this.get(call);
    const append = data.append && !task?.showingSummary;
    if (task) {
      task.showingSummary = false;
      const port = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d+)/i.exec(data.text);
      if (port) task.portHint = Number(port[1]);
    }
    this.streams.add(call);
    this.emit({ type: "output", toolCallId: call, text: data.text, append });
  }
  // Only consume the negotiated extension. The stock v1 SDK's session/update
  // union rejects extension-only variants before its notification handler.
  consume(message: unknown, sessionId: string, running = true) {
    const frame = message as {
      id?: unknown;
      method?: string;
      params?: { sessionId?: string; update?: { sessionUpdate?: unknown } };
    };
    if (
      !frame ||
      frame.id !== undefined ||
      frame.method !== "session/update" ||
      frame.params?.sessionId !== sessionId ||
      typeof frame.params.update?.sessionUpdate !== "string" ||
      !frame.params.update.sessionUpdate.startsWith("async_task_")
    )
      return false;
    const u = update.safeParse(frame.params.update).data;
    if (!u) return true;
    const key = u.asyncTaskId;
    if (u.sessionUpdate === "async_task_spawned" && u.taskType === "turn") {
      if (this.endedTurns.has(key)) return true;
      if (!running || this.released) {
        this.endedTurns.add(key);
        this.emit({ type: "background_resume", asyncTaskId: key });
      } else {
        this.turns.add(key);
        this.settle();
      }
      return true;
    }
    if (this.turns.has(key)) {
      if (u.state && !["running", "paused"].includes(u.state)) {
        this.turns.delete(key);
        if (u.state === "failed") this.failed = true;
        this.endedTurns.add(key);
        this.quietUntil = Date.now() + 800;
        this.settle();
      }
      return true;
    }
    let task = this.tasks.get(key);
    if (u.sessionUpdate === "async_task_spawned") {
      if (
        !running ||
        this.released ||
        task ||
        u.taskType !== "shell" ||
        !u.toolCallId ||
        this.get(u.toolCallId)
      )
        return true;
      task = {
        toolCallId: u.toolCallId,
        title: u.name || "后台命令",
        status: { id: key, state: "running", canStop: u.canStop === true },
      };
      this.tasks.set(key, task);
      if (this.done) {
        this.starting = Date.now() + 2600;
        this.startProbe();
      }
    }
    if (!task || (u.toolCallId && task.toolCallId !== u.toolCallId)) return true;
    if (u.outputFilePath) task.path = u.outputFilePath;
    if (u.summary && !task.tail && !this.streams.has(task.toolCallId)) {
      task.showingSummary = true;
      this.emit({ type: "output", toolCallId: task.toolCallId, text: u.summary });
    }
    if (u.canStop !== undefined && u.canStop !== task.status.canStop)
      task.status = { ...task.status, canStop: u.canStop };
    if (u.state && (active(task) || !["running", "paused"].includes(u.state))) {
      task.status = { ...task.status, state: u.state };
      if (!active(task)) {
        // A task_notification can precede the autonomous turn. A stop only
        // needs to drain the last terminal packets.
        this.quietUntil = Date.now() + (u.state === "stopped" ? 800 : 2800);
        if (!this.open) {
          clearTimeout(this.probe);
          this.probe = undefined;
        }
      }
    }
    this.changed(task.toolCallId, task.title, task.status);
    this.settle();
    return true;
  }
  async refresh(call: string, sessionId: string, temp?: string) {
    const task = this.get(call);
    if (
      this.streams.has(call) ||
      !task?.path ||
      !active(task) ||
      Date.now() - (task.readAt ?? 0) < 500
    )
      return;
    task.readAt = Date.now();
    const text = await commandTail(task.path, sessionId, task.status.id, temp).catch(
      () => undefined,
    );
    if (
      text &&
      !this.streams.has(call) &&
      task === this.get(call) &&
      active(task) &&
      text !== task.tail
    ) {
      task.showingSummary = false;
      task.tail = text;
      this.emit({ type: "output", toolCallId: call, text });
    }
  }
  async stop(call: string, id: string, request: () => Promise<unknown>) {
    const task = this.tasks.get(id);
    if (!task || task.toolCallId !== call || !task.status.canStop || !active(task) || task.stopping)
      return false;
    task.stopping = true;
    try {
      return z.object({ stopped: z.literal(true) }).safeParse(await request()).success;
    } finally {
      task.stopping = false;
    }
  }
  private startProbe() {
    if (!this.scanning && !this.probe && this.before && this.open) void this.scan(this.before);
  }
  private async scan(previous: Promise<Set<string>>) {
    this.scanning = true;
    const [before, now] = await Promise.all([previous, listeners()]);
    const root = this.root;
    if (this.before !== previous) return;
    this.scanning = false;
    if (!root || !this.open) return;
    const running = [...this.tasks.values()].filter(active);
    const ports = now.listeners.filter(
      (l) =>
        l.pid !== root && belongs(l.pid, root, now.parents) && !before.has(`${l.pid}:${l.port}`),
    );
    const unassigned = running.filter((s) => !s.status.port);
    for (const task of unassigned) {
      // Do not guess which of several shells owns a socket. Even a port
      // printed by the command must belong to this adapter's process tree.
      const available = ports.filter((l) => !running.some((s) => s.status.port === l.port));
      const listener =
        available.find((l) => l.port === task.portHint) ??
        (unassigned.length === 1 && new Set(available.map((l) => l.pid)).size === 1
          ? available[0]
          : undefined);
      if (listener) {
        task.status = { ...task.status, port: listener.port, family: listener.family };
        this.changed(task.toolCallId, task.title, task.status);
      }
    }
    this.settle();
    if (running.some((s) => !s.status.port))
      this.probe = setTimeout(() => {
        this.probe = undefined;
        this.startProbe();
      }, 1500);
  }
  wait() {
    if (!this.tasks.size && !this.turns.size) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      this.done = resolve;
      this.fail = reject;
      this.starting = Date.now() + (this.open ? 2600 : 0);
      this.startProbe();
      this.settle();
    });
  }
  private display(waiting: boolean, promptReady = false) {
    if (waiting === this.waiting && promptReady === this.promptReady) return;
    this.promptReady = promptReady;
    this.waiting = waiting;
    this.emit({ type: "command_wait", waiting, promptReady });
  }
  // A prompt has already returned. At this point injection is not a valid
  // delivery mechanism, but session/prompt can run on the same connection.
  beginFollowup() {
    if (!this.done || this.turns.size || this.followup || !this.open) return false;
    this.followup = true;
    this.settle();
    return true;
  }
  failFollowup(error: unknown) {
    this.fail?.(error);
    this.finish();
  }
  endFollowup() {
    this.followup = false;
    this.settle();
  }
  detach() {
    if (!this.waiting || !this.done || this.turns.size || this.followup) return false;
    this.finish();
    return true;
  }
  private finish() {
    clearTimeout(this.timer);
    this.released = true;
    this.display(false);
    this.done?.();
    this.done = undefined;
    this.fail = undefined;
  }
  private settle() {
    if (!this.done) return;
    clearTimeout(this.timer);
    const busy = this.turns.size > 0 || this.followup;
    const shells = [...this.tasks.values()].filter(active);
    // A short job may finish while a long-lived service is still running.
    // Its notification can start a turn even when all remaining shells listen.
    const delay = Math.max(shells.length ? this.starting : 0, this.quietUntil) - Date.now();
    const pending = shells.some((s) => !s.status.port);
    this.display(
      !busy && pending && this.starting <= Date.now(),
      !busy && shells.length > 0 && (pending || delay > 0),
    );
    if (busy) return;
    if (delay > 0) this.timer = setTimeout(() => this.settle(), delay);
    else if (!pending) this.finish();
  }
  clear() {
    this.finish();
    clearTimeout(this.probe);
    this.before = undefined;
    this.scanning = false;
    this.probe = undefined;
    this.endedTurns.clear();
    this.quietUntil = 0;
    this.starting = 0;
    this.released = false;
    this.failed = false;
    this.followup = false;
    this.turns.clear();
    this.tasks.clear();
    this.streams.clear();
  }
}
