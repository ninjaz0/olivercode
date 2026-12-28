import assert from "node:assert/strict";
import test from "node:test";
import { EngineEvent, type Task, type TerminalInfo } from "@olivercode/contracts";
import { full, warn, watching } from "../src/windows/policy.ts";
import { request } from "../src/windows/protocol.ts";
import { Scope } from "../src/windows/scope.ts";

const own = { taskId: "a", workDir: "/a", projectDir: "/a" } as Task;
const tasks = new Map([
  ["a", own],
  ["s", { ...own, sideOf: "a", taskId: "s" }],
  ["b", { ...own, taskId: "b" }],
]);
const session = { terminalId: "ok", taskId: "a", projectDir: "/a" } as TerminalInfo;
const scope = new Scope(
  "a",
  tasks,
  new Map([
    ["ok", session],
    ["other", { ...session, taskId: "b" }],
    ["login", { ...session, loginAgentId: "x" }],
  ]),
);
const read = (input: unknown) =>
  scope.call({ service: "engine", method: "request", input }, async () => ({
    type: "tasks",
    tasks: [...tasks.values()],
  }));
test("窗口总数计入主窗口和预留名额，内存告警或读取失败均需确认", () => {
  assert.equal(full(1, 1), false);
  assert.equal(full(2, 1), true);
  assert.equal(full(3, 0), true);
  assert.equal(warn(), true);
  assert.equal(warn(["disk", "memory"]), true);
  assert.equal(warn(["disk"]), false);
});
test("仅当前聚焦、可见且未最小化的任务窗口抑制重复提醒", () => {
  const visible = {
    isDestroyed: () => false,
    isFocused: () => true,
    isVisible: () => true,
    isMinimized: () => false,
  };
  assert.ok(watching(visible));
  assert.ok(!watching());
  assert.ok(!watching({ ...visible, isMinimized: () => true }));
  assert.ok(!watching({ ...visible, isVisible: () => false }));
  assert.ok(!watching({ ...visible, isFocused: () => false }));
  assert.ok(!watching({ ...visible, isDestroyed: () => true }));
});
test("返回主窗口仍携带合并请求编号和标签", () => {
  const value = { type: "focus", route: { page: "pr", taskId: "a", number: 42, tab: "checks" } };
  assert.deepEqual(request.parse(value), value);
});
test("任务窗口快照和回放只含本任务和旁问，异项仅前进游标", async () => {
  assert.deepEqual(await read({ type: "tasks" }), { type: "tasks", tasks: [own, tasks.get("s")] });
  const push = scope.push({
    service: "engine",
    event: { type: "task", task: tasks.get("b"), seq: 12, at: 15 },
  });
  const event = EngineEvent.parse(push?.event);
  assert.equal(event.seq, 12);
  assert.equal(event.type, "receipt");
  await assert.rejects(read({ type: "draft", taskId: "b", key: "main" }));
  await assert.rejects(read({ type: "delete_task", taskId: "a" }));
  await assert.rejects(read({ type: "draft", key: "main" }));
});
test("任务窗口只转发自己的终端，其他服务默认关闭", async () => {
  for (const terminalId of ["login", "other", "missing", "ok"]) {
    const push = { service: "terminal" as const, event: { type: "output", terminalId } };
    assert.equal(scope.push(push), terminalId === "ok" ? push : undefined);
  }
  for (const service of ["secrets", "setup", "settings", "shell"] as const)
    await assert.rejects(scope.call({ service, method: "set", input: {} }, async () => {}));
  assert.equal(request.safeParse({ type: "detach", taskId: "a", owner: "a" }).success, false);
  assert.equal(
    request.safeParse({ type: "focus", route: { page: "task", taskId: "a", entryId: "e" } })
      .success,
    true,
  );
});
