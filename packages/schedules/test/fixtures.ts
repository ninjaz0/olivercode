import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import {
  type Command,
  type EngineEvent,
  type EnginePort,
  type Request,
  type Response,
  Schedule,
  ScheduleDraft,
  type ScheduleRun,
  SchedulesApi,
  ServiceError,
  Task,
  Tool,
} from "@olivercode/contracts";
import { type Clock, createSchedules, type SchedulesOptions } from "../src/index.ts";

export const minute = 60000;
export const start = +new Date(2028, 0, 2, 8, 0);
export const projectDir = "D:\\文件夹 <svg onload=alert(1)>";
export const draft = ScheduleDraft.parse({
  work: { kind: "text", text: "汇总昨天的订单" },
  projectDir,
  agentId: "fake",
  cadence: { kind: "every", minutes: 5 },
});
export const toolWork = { kind: "tool", toolId: "tool", values: { 姓名: "订单" } } as const;
class FakeClock implements Clock {
  time = start;
  alarm?: () => Promise<void>;
  ms = 0;
  refreshZone?: () => void;
  now = () => this.time;
  after(ms: number, callback: () => Promise<void>) {
    assert.ok(ms > 0 && ms <= 30000);
    assert.equal(this.alarm, undefined);
    this.ms = ms;
    this.alarm = callback;
    return () => {
      if (this.alarm === callback) this.alarm = undefined;
    };
  }
  async jump(time: number) {
    this.time = time;
    const alarm = this.alarm;
    assert.ok(alarm);
    this.alarm = undefined;
    await alarm();
  }
}

export class FakeEngine implements EnginePort {
  tasks = new Map<string, Task>();
  commands = new Map<string, Command>();
  requests: Request[] = [];
  trusted = true;
  missing = false;
  offline?: "before" | "after";
  gate?: (message: Request) => Promise<void> | undefined;
  clock: Clock;
  constructor(clock: Clock) {
    this.clock = clock;
  }
  listeners = new Set<(event: EngineEvent) => void>();
  seq = 0;
  subscribe(fn: (event: EngineEvent) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  publish(task: Task) {
    this.tasks.set(task.taskId, task);
    for (const fn of this.listeners)
      fn({ type: "task", task, seq: ++this.seq, at: this.clock.now() });
  }
  set(taskId: string, state: Task["state"], more: Partial<Task> = {}) {
    const task = this.tasks.get(taskId);
    assert.ok(task);
    this.publish({ ...task, state, ...more });
  }
  delete(taskId: string) {
    this.tasks.delete(taskId);
    for (const fn of this.listeners)
      fn({ type: "task_deleted", taskId, seq: ++this.seq, at: this.clock.now() });
  }
  async request(input: Request): Promise<Response> {
    const message = structuredClone(input);
    this.requests.push(message);
    await this.gate?.(message);
    if (message.type === "tasks") return { type: "tasks", tasks: [...this.tasks.values()] };
    if (message.type === "project")
      return {
        type: "project",
        projectDir: message.projectDir,
        trusted: this.trusted,
        missing: this.missing,
        recoveryPending: false,
        pinned: false,
        actions: [],
      };
    if (!("commandId" in message) || !("taskId" in message)) throw new Error("unexpected");
    const { taskId, commandId } = message;
    if (this.offline === "before") throw new Error("offline");
    const old = this.commands.get(commandId);
    if (old) assert.deepEqual(message, old);
    else {
      if (message.type === "send" && this.tasks.get(taskId)?.state === "running")
        throw new ServiceError("task_busy");
      this.commands.set(commandId, message);
      switch (message.type) {
        case "create":
          assert.ok(!this.tasks.has(taskId));
          this.publish(
            Task.parse({
              ...message,
              state: "running",
              turnId: crypto.randomUUID(),
              createdAt: this.clock.now(),
              updatedAt: this.clock.now(),
              workDir: message.projectDir,
              quota: { kind: "unknown" },
            }),
          );
          break;
        case "send":
          this.set(taskId, "running", { turnId: crypto.randomUUID() });
          break;
        case "set_permission":
          this.set(taskId, "completed", { permission: message.permission });
          break;
        case "set_box":
          this.set(taskId, "completed", { box: message.box });
          break;
        default:
          throw new Error("unexpected");
      }
    }
    if (this.offline === "after") throw new Error("offline");
    return {
      type: "receipt",
      commandId,
      taskId,
      status: message.type === "create" || message.type === "send" ? "accepted" : "done",
    };
  }
}

export async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "oc-schedules-"));
  const clock = new FakeClock();
  const engine = new FakeEngine(clock);
  const tools = {
    missing: false,
    seeds: 0,
    released: [] as string[],
    async list() {
      return {
        tools: this.missing
          ? []
          : [
              Tool.parse({
                toolId: "tool",
                source: "mine",
                manifest: { version: 1, category: "office", name: "日报", prompts: ["写日报"] },
                files: [],
                pinned: false,
                uses: 0,
                updatedAt: 1,
              }),
            ],
      };
    },
    async prepare(input: Parameters<SchedulesOptions["tools"]["prepare"]>[0]) {
      if (this.missing) throw new ServiceError("not_found");
      return { text: `写日报 ${input.values.姓名}`, seedId: `seed-${++this.seeds}`, missing: [] };
    },
    async releaseSeed(id: string) {
      this.released.push(id);
    },
  };
  const options: SchedulesOptions = { dir, engine, tools, clock, agentAvailable: () => true };
  let service = createSchedules(options);
  await service.start();
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    dir,
    options,
    tools,
    clock,
    engine,
    get service() {
      return service;
    },
    get api() {
      return service.handlers;
    },
    async restart(now = clock.time) {
      await service.close();
      assert.equal(engine.listeners.size, 0);
      assert.equal(clock.alarm, undefined);
      clock.time = now;
      service = createSchedules(options);
      await service.start();
    },
    async save(patch: Partial<ScheduleDraft> = {}, scheduleId?: string) {
      return Schedule.parse(
        await service.handlers.save({ scheduleId, schedule: { ...draft, ...patch } }),
      );
    },
    async runs(scheduleId: string): Promise<ScheduleRun[]> {
      return SchedulesApi.methods.runs.output.parse(await service.handlers.runs({ scheduleId }))
        .runs;
    },
    async get(scheduleId: string) {
      const s = (await service.handlers.list({})).schedules.find(
        (s) => s.scheduleId === scheduleId,
      );
      return Schedule.parse(s);
    },
  };
}
