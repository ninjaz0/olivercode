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
  for (const service of ["secrets", "setup", "settings", "shell", "remote"] as const)
    await assert.rejects(scope.call({ service, method: "set", input: {} }, async () => {}));
  assert.equal(request.safeParse({ type: "detach", taskId: "a", owner: "a" }).success, false);
  assert.equal(
    request.safeParse({ type: "focus", route: { page: "task", taskId: "a", entryId: "e" } })
      .success,
    true,
  );
});
test("独立窗口只操作当前任务的密钥、浏览器和工具，不能改项目规则", async () => {
  const run = async () => true;
  for (const service of ["secrets", "shell", "connect"] as const) {
    const methods =
      service === "secrets"
        ? ["submit", "decline"]
        : service === "shell"
          ? ["previewAnswer", "previewPending", "deviceAnswer", "devicePending", "deviceSessions"]
          : ["showApp"];
    for (const method of methods) {
      assert.ok(await scope.call({ service, method, input: { taskId: "a" } }, run));
      await assert.rejects(scope.call({ service, method, input: { taskId: "b" } }, run));
    }
  }
  for (const method of ["status", "skills", "change", "expand"]) {
    for (const context of [
      { projectDir: "/a", taskId: "a" },
      { projectDir: "/a" },
      { projectDir: "/b", taskId: "a" },
      { projectDir: "/a", taskId: "b" },
    ]) {
      const exec = scope.call(
        {
          service: "connect",
          method,
          input: ["change", "expand"].includes(method) ? { context } : context,
        },
        run,
      );
      if (context.taskId === "a" && context.projectDir === "/a") assert.ok(await exec);
      else await assert.rejects(exec);
    }
  }
  assert.ok(await scope.call({ service: "tools", method: "list", input: {} }, run));
  await assert.rejects(scope.call({ service: "tools", method: "save", input: {} }, run));
  assert.equal(
    scope.push({ service: "shell", event: { type: "browser", taskId: "b" } }),
    undefined,
  );
  assert.ok(scope.push({ service: "shell", event: { type: "browser", taskId: "a" } }));
});
test("独立窗口隔离录音、临时文字和朗读，关闭时仅释放自己的会话", async () => {
  const a = new Scope("a", tasks, new Map());
  const b = new Scope("b", tasks, new Map());
  const calls: { method: string; input: unknown }[] = [];
  const dispatch = async (c: { method: string; input: unknown }) => {
    calls.push(c);
    return c.method === "finish" ? { recording: { clipId: "mine" } } : {};
  };
  const record = {
    service: "speech",
    method: "start",
    input: { sessionId: "same", taskId: "a" },
  } as const;
  await assert.rejects(b.call(record, dispatch));
  await a.call(record, dispatch);
  assert.ok(calls[0]);
  const { sessionId } = calls[0].input as { sessionId: string };
  assert.notEqual(sessionId, "same");
  const partial = {
    service: "speech",
    event: { type: "partial", sessionId, text: "hello" },
  } as const;
  assert.deepEqual(a.push(partial)?.event, { ...partial.event, sessionId: "same" });
  assert.equal(b.push(partial), undefined);
  for (const method of ["cancel", "push", "finish", "cancelSynthesis"])
    await assert.rejects(b.call({ ...record, method, input: { sessionId } }, dispatch));
  await a.call({ ...record, method: "finish" }, dispatch);
  const clip = { ...record, method: "listen", input: { clipId: "mine" } };
  await a.call(clip, dispatch);
  await assert.rejects(b.call(clip, dispatch));
  await assert.rejects(a.call({ ...clip, method: "recordings" }, dispatch));
  await a.call(record, dispatch);
  a.voice.close();
  assert.equal(calls.at(-1)?.method, "cancel");
  const previous = calls.at(-2);
  assert.ok(previous);
  assert.deepEqual(calls.at(-1)?.input, {
    sessionId: (previous.input as { sessionId: string }).sessionId,
  });
});
test("独立窗口仅显示项目绑定，详情必须是已关联工单", async () => {
  const account = { tracker: "github", host: "example.org", account: "me" };
  const ref = { ...account, scope: "one", key: "42" };
  const run = async ({ method }: { method: string }) =>
    method === "links"
      ? [{ taskId: "a", ref }]
      : method === "status"
        ? {
            bindings: [
              { ...account, projectDir: "/a", scopes: ["one"] },
              { ...account, projectDir: "/b", scopes: ["two"] },
            ],
            connections: [{ ...account, scopes: [{ id: "one" }, { id: "two" }] }],
            views: [{}],
            pending: [{}],
          }
        : true;
  const call = (method: string, input: unknown) =>
    scope.call({ service: "issues", method, input }, run);
  const status = (await call("status", {})) as {
    connections: { scopes: unknown[] }[];
    pending: unknown[];
  };
  assert.deepEqual(status.connections[0]?.scopes, [{ id: "one" }]);
  assert.deepEqual(status.pending, []);
  assert.ok(await call("link", { taskId: "a", ref }));
  assert.ok(await call("detail", { ref }));
  await assert.rejects(call("detail", { ref: { ...ref, key: "43" } }));
  await assert.rejects(call("link", { taskId: "a", ref: { ...ref, scope: "two" } }));
  await assert.rejects(call("unlink", { taskId: "b", ref }));
});
