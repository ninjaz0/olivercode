import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ToolDetails } from "@olivercode/contracts";
import { z } from "zod";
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
  private timer?: NodeJS.Timeout;
  private emit: AgentSink;
  private changed: (call: string, title: string, state: Status) => void;
  constructor(emit: AgentSink, changed: (call: string, title: string, state: Status) => void) {
    this.emit = emit;
    this.changed = changed;
  }
  get(call: string) {
    return [...this.tasks.values()].find((s) => s.toolCallId === call);
  }
  // A state summary is a fallback. It may arrive between the last two
  // terminal packets, and must never replace their contents.
  output(call: string, data: { text: string; append: boolean }) {
    const task = this.get(call);
    const append = data.append && !task?.showingSummary;
    if (task) task.showingSummary = false;
    this.streams.add(call);
    this.emit({ type: "output", toolCallId: call, text: data.text, append });
  }
  // Only consume the negotiated extension. The stock v1 SDK's session/update
  // union rejects extension-only variants before its notification handler.
  consume(message: unknown, sessionId: string) {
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
    let task = this.tasks.get(key);
    if (u.sessionUpdate === "async_task_spawned") {
      if (task || u.taskType !== "shell" || !u.toolCallId || this.get(u.toolCallId)) return true;
      task = {
        toolCallId: u.toolCallId,
        title: u.name || "后台命令",
        status: { id: key, state: "running", canStop: u.canStop === true },
      };
      this.tasks.set(key, task);
      clearTimeout(this.timer);
    }
    if (!task || (u.toolCallId && task.toolCallId !== u.toolCallId)) return true;
    if (u.outputFilePath) task.path = u.outputFilePath;
    if (u.summary && !task.tail && !this.streams.has(task.toolCallId)) {
      task.showingSummary = true;
      this.emit({ type: "output", toolCallId: task.toolCallId, text: u.summary });
    }
    if (u.canStop !== undefined && u.canStop !== task.status.canStop)
      task.status = { ...task.status, canStop: u.canStop };
    if (u.state && (active(task) || !["running", "paused"].includes(u.state)))
      task.status = { ...task.status, state: u.state };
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
  wait() {
    if (!this.tasks.size) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.done = resolve;
      this.settle();
    });
  }
  private settle() {
    // task_notification precedes the final output frame. The adapter waits
    // up to 500 ms for its closing line. Running shells have no time limit.
    if (!this.done || [...this.tasks.values()].some(active)) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.done, 800);
  }
  clear() {
    clearTimeout(this.timer);
    this.done?.();
    this.done = undefined;
    this.tasks.clear();
    this.streams.clear();
  }
}
