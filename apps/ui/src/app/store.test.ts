/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  type EngineEvent,
  type EnginePort,
  Entry,
  type Request,
  type Response,
  Task,
} from "@olivercode/contracts";
import { AppStore } from "./store.ts";

const task = Task.parse({
  taskId: "a",
  projectDir: "D:\\demo",
  workDir: "D:\\demo",
  agentId: "fake",
  turnId: "t",
  state: "running",
  createdAt: 1,
  updatedAt: 1,
  quota: { kind: "unknown" },
});
const message = (id: string) =>
  Entry.parse({
    kind: "message",
    entryId: id,
    taskId: "a",
    turnId: "t",
    at: 1,
    role: "assistant",
    text: id,
  });
const conversation: Response = {
  type: "conversation",
  task,
  entries: [message("old")],
  turns: [],
  queue: [],
};
const changed = (seq: number): EngineEvent => ({
  type: "task",
  task: { ...task, title: String(seq) },
  at: 1,
  seq,
});
let draw: FrameRequestCallback | undefined;
globalThis.requestAnimationFrame = (f) => {
  draw = f;
  return 1;
};

class Engine implements EnginePort {
  log: EngineEvent[] = [];
  reads: Request[] = [];
  first = 1;
  batch = 500;
  intercept?: (q: Request) => Promise<Response> | undefined;
  push: (e: EngineEvent) => void = () => {};
  subscribe(l: (e: EngineEvent) => void) {
    this.push = l;
    return () => {};
  }
  async request(q: Request): Promise<Response> {
    this.reads.push(q);
    const response = this.intercept?.(q);
    if (response) return response;
    switch (q.type) {
      case "events":
        return {
          type: q.type,
          resetRequired: q.after < this.first - 1,
          latestSeq: this.log.at(-1)?.seq ?? 0,
          events: this.log.filter((e) => e.seq > q.after).slice(0, this.batch),
        };
      case "tasks":
        return { type: q.type, tasks: [task, { ...task, taskId: "b" }] };
      case "projects":
        return { type: q.type, projects: [] };
      case "groups":
        return { type: q.type, groups: [] };
      case "agents":
        return { type: q.type, agents: [] };
      case "conversation":
        return conversation;
      default:
        throw new Error(q.type);
    }
  }
}
async function setup() {
  const engine = new Engine();
  const store = new AppStore({ engine });
  await store.refresh();
  assert.ok(store.get().ready);
  return { store, engine };
}
test("从 0 跳号也补齐，分页去重，不重读其他任务，合并一帧内的通知", async () => {
  const { store, engine } = await setup();
  draw?.(0);
  let ticks = 0;
  store.subscribe(() => ticks++);
  const other = store.get().tasks.get("b");
  engine.log = [1, 2, 3, 4, 5].map(changed);
  engine.batch = 2;
  engine.push(changed(5));
  engine.push(changed(3));
  assert.equal(store.refresh(), store.refresh());
  await store.refresh();
  engine.push(changed(4));
  assert.equal(store.get().tasks.get("a")?.title, "5");
  assert.equal(store.get().tasks.get("b"), other);
  assert.equal(engine.reads.filter((q) => q.type === "tasks").length, 1);
  assert.ok(engine.reads.some((q) => q.type === "events" && q.after === 4));
  assert.equal(ticks, 0);
  draw?.(0);
  assert.equal(ticks, 1);
});

test("初次读取列表时丢了最后一个推送，仍会从日志补回", async () => {
  const engine = new Engine();
  engine.intercept = (q) => {
    if (q.type === "tasks") engine.log.push(changed(1));
    return undefined;
  };
  const store = new AppStore({ engine });
  await store.refresh();
  assert.equal(store.get().tasks.get("a")?.title, "1");
});
test("并发打开合并请求，合并早到的新增、更新、删除和排队消息", async () => {
  const { store, engine } = await setup();
  const gate = Promise.withResolvers<Response>();
  engine.intercept = (q) => (q.type === "conversation" ? gate.promise : undefined);
  const a = store.open("a");
  assert.equal(a, store.open("a"));
  const tasks = store.get().tasks;
  engine.push({ type: "entry", seq: 1, at: 1, entry: message("new") });
  engine.push({
    type: "entry",
    seq: 2,
    at: 1,
    entry: { ...message("new"), kind: "file", path: "updated" },
  });
  engine.push({ type: "entries_removed", seq: 3, at: 1, taskId: "a", entryIds: ["old"] });
  engine.push({
    type: "queue",
    seq: 4,
    at: 1,
    taskId: "a",
    messages: [{ taskId: "a", queueId: "q", text: "next", at: 1, when: "now", paused: true }],
  });
  gate.resolve(conversation);
  await a;
  assert.equal(store.get().tasks, tasks);
  assert.deepEqual(
    store
      .get()
      .details.get("a")
      ?.entries.map((x) => x.kind),
    ["file"],
  );
  assert.equal(store.get().details.get("a")?.queue[0]?.paused, true);
});
test("任务在读取中删除，晚到的对话不会使任务复活", async () => {
  const { store, engine } = await setup();
  const read = store.open("a");
  engine.push({ type: "task_deleted", taskId: "a", seq: 1, at: 1 });
  await read;
  assert.equal(store.get().tasks.has("a"), false);
  assert.equal(store.get().details.has("a"), false);
});
test("日志截断期间新打开的对话会重读，过期失败不能清掉新的请求", async () => {
  const { store, engine } = await setup();
  engine.log = [changed(3)];
  engine.first = 3;
  const old = Promise.withResolvers<Response>();
  const fresh = Promise.withResolvers<Response>();
  let count = 0;
  engine.intercept = (q) =>
    q.type === "conversation" ? (++count === 1 ? old.promise : fresh.promise) : undefined;
  const sync = store.refresh();
  const read = store.open("a");
  await sync;
  assert.equal(count, 2);
  old.reject(new Error("disconnected"));
  await assert.rejects(read);
  const current = store.open("a");
  assert.equal(count, 2);
  fresh.resolve(conversation);
  await current;
  assert.ok(store.get().details.has("a"));
  assert.ok(!store.get().detailErrors?.has("a"));
});
test("启动失败、对话返回错误回执都可重试，缺少分组接口不妨碍看任务", async () => {
  const engine = new Engine();
  engine.intercept = (q) => (q.type === "tasks" ? Promise.reject(new Error("offline")) : undefined);
  const store = new AppStore({ engine });
  await store.refresh();
  assert.equal(store.get().syncError, true);
  assert.equal(store.get().ready, false);
  engine.intercept = (q) =>
    q.type === "groups"
      ? Promise.reject(new Error("not_implemented"))
      : q.type === "conversation"
        ? Promise.resolve({ type: "receipt", status: "failed", commandId: "x" })
        : undefined;
  await store.refresh();
  assert.ok(store.get().missingLists);
  assert.ok(store.get().tasks.has("a"));
  await assert.rejects(store.open("a"));
  assert.ok(store.get().detailErrors?.has("a"));
  engine.intercept = undefined;
  await store.open("a");
  assert.ok(store.get().details.has("a"));
});

test("重读期间创建并打开新任务，补漏后不会丢掉新对话", async () => {
  const { store, engine } = await setup();
  engine.log = [changed(3)];
  engine.first = 3;
  const gate = Promise.withResolvers<Response>();
  const reading = Promise.withResolvers<void>();
  engine.intercept = (q) => {
    if (q.type === "tasks") {
      reading.resolve();
      return gate.promise;
    }
  };
  const sync = store.refresh();
  await reading.promise;
  engine.log.push(changed(4));
  engine.push(changed(4));
  await store.open("a");
  gate.resolve({ type: "tasks", tasks: [] });
  await sync;
  assert.equal(store.get().tasks.get("a")?.title, "4");
  assert.ok(store.get().details.has("a"));
});

test("事件服务连续要求在同一序号重置，停止重试并显示错误", async () => {
  const { store, engine } = await setup();
  let reads = 0;
  engine.intercept = (q) => {
    if (q.type === "events") {
      reads++;
      if (reads > 2) throw new Error("unexpected_read");
      return Promise.resolve({ type: "events", events: [], latestSeq: 4, resetRequired: true });
    }
  };
  await store.refresh();
  assert.equal(reads, 2);
  assert.equal(store.get().syncError, true);
});

test("重连时日志倒退，丢弃前一个数据库中缓存的推送", async () => {
  const { store, engine } = await setup();
  engine.push(changed(1));
  const reconnect = store.refresh();
  engine.push(changed(2));
  await reconnect;
  assert.equal(store.get().tasks.get("a")?.title, "");
  assert.ok(!store.get().syncError);
});

test("已打开的大对话更新尾部时，其他条目与列表保留引用", async () => {
  const { store, engine } = await setup();
  const entries = Array.from({ length: 10000 }, (_, i) => ({
    ...message("x"),
    entryId: String(i),
  }));
  engine.intercept = (q) =>
    q.type === "conversation" ? Promise.resolve({ ...conversation, entries }) : undefined;
  await store.open("a");
  const before = store.get();
  for (let seq = 1; seq <= 200; seq++)
    engine.push({ type: "entry", seq, at: seq, entry: { ...message("9999"), at: seq } });
  const after = store.get().details.get("a")?.entries;
  assert.equal(after?.length, 10000);
  assert.equal(after?.at(-1)?.at, 200);
  assert.equal(after?.[9998], before.details.get("a")?.entries[9998]);
  assert.equal(before.tasks, store.get().tasks);
});

test("列表读完但补漏时再次断线，重试会重新加载已打开的对话", async () => {
  const { store, engine } = await setup();
  await store.open("a");
  engine.log = [changed(5)];
  engine.first = 5;
  engine.intercept = (q) =>
    q.type === "events" && q.after === 5 ? Promise.reject(new Error("offline")) : undefined;
  await store.refresh();
  assert.ok(store.get().syncError);
  engine.intercept = undefined;
  await store.refresh();
  assert.ok(!store.get().syncError);
  assert.equal(store.get().details.get("a")?.entries[0]?.entryId, "old");
});
