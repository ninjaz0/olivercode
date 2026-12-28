import assert from "node:assert/strict";
import test from "node:test";
import { type AppContext, AppProblem, keepAppResult, resolveApp } from "../src/app.ts";
import { declarations, parseCall } from "../src/tools.ts";

const ctx: AppContext = {
  mode: "do",
  assigned: false,
  services: new Set(["schedules", "settings", "issues", "forge", "terminal", "project"]),
};
function names(context: AppContext) {
  const result = resolveApp({}, context);
  assert.ok("help" in result);
  return (result.help as { actions: [string, string][] }).actions.map(([name]) => name);
}
test("每轮只多一条声明。所有操作都能按需查看参数，目录与执行权限一致", () => {
  const declared = declarations("write");
  assert.equal(declared.filter((t) => t.name === "app").length, 1);
  const json = JSON.stringify(declared.find((t) => t.name === "app"));
  console.log("app 声明字符数", Array.from(json).length, "UTF-8 字节数", Buffer.byteLength(json));
  assert.ok(json.length < 800);
  const all = names(ctx);
  assert.ok(all.length > 45);
  for (const name of all) {
    const result = resolveApp({ name }, ctx);
    assert.ok("help" in result);
    assert.ok(Buffer.byteLength(JSON.stringify(result.help)) < 28000, name);
    for (const mode of ["do", "helper", "side", "plan", "notify"] as const) {
      const c = { ...ctx, mode };
      if (!names(c).includes(name)) {
        assert.throws(() => resolveApp({ name }, c), AppProblem);
        assert.throws(() => resolveApp({ name, args: {} }, c), AppProblem);
      }
    }
  }
  assert.ok(!names({ ...ctx, assigned: true }).includes("launch_tasks"));
  assert.ok(!names({ ...ctx, services: new Set() }).includes("create_issue"));
  assert.ok(!names({ ...ctx, mode: "plan" }).includes("launch_tasks"));
  assert.ok(!names({ ...ctx, mode: "side" }).includes("list_issues"));
  assert.ok(!names({ ...ctx, mode: "notify" }).includes("run_schedule"));
});
test("拒绝越权字段和密钥值，允许讨论密钥、超长中文和普通路径", () => {
  for (const name of [
    "delete",
    "untrust",
    "approve",
    "set_permission",
    "consume_secret",
    "__proto__",
    "constructor",
  ]) {
    assert.throws(() => resolveApp({ name, args: {} }, ctx), AppProblem);
  }
  for (const args of [
    { permission: "all" },
    { taskId: "other" },
    { projectDir: "root" },
    { attachments: [] },
    { text: `sk-${"x".repeat(48)}` },
  ]) {
    assert.throws(
      () => resolveApp({ name: "launch_tasks", args: { tasks: [{ text: "查看", ...args }] } }, ctx),
      AppProblem,
    );
  }
  assert.ok(
    "call" in
      resolveApp(
        {
          name: "launch_tasks",
          args: { tasks: [{ text: `看一下密码、API_KEY、token 这些词\n${"例".repeat(12000)}` }] },
        },
        ctx,
      ),
  );
});

test("软件操作开关与外接工具分开，浏览器只在已接入的动手轮登记", () => {
  const menu = { gateway: true, browser: true, hidden: ["app"] };
  const tools = declarations("write", menu).map((t) => t.name);
  assert.ok(!tools.includes("app") && tools.includes("browser") && tools.includes("tool_call"));
  assert.equal(
    parseCall({ name: "app", arguments: { name: "list_tasks", args: {} } }, "write", menu),
    undefined,
  );
  const catalog = (c: AppContext) => {
    const result = resolveApp({}, c);
    assert.ok("help" in result);
    return (result.help as { browser?: string }).browser;
  };
  assert.match(catalog({ ...ctx, browser: true }) ?? "", /browser/);
  assert.equal(catalog(ctx), undefined);
  for (const mode of ["plan", "side", "helperRead", "notify"] as const)
    assert.equal(catalog({ ...ctx, mode, browser: true }), undefined);
});

test("指出参数路径和要求，不回显错误值", () => {
  for (const [name, args, expected] of [
    [
      "launch_tasks",
      { tasks: [{ text: "这是私密输入", copy: "这是私密输入" }] },
      /tasks\[0\]\.copy.*boolean/,
    ],
    [
      "schedule_task",
      { text: "这是私密输入", cadence: { kind: "daily", time: "这是私密输入" } },
      /cadence\.time.*HH:mm/,
    ],
    ["schedule_task", { title: "这是私密输入" }, /args\.text.*args\.cadence/s],
    ["update_task", { taskId: "t", extra: "这是私密输入" }, /extra/],
    ["group_tasks", { taskIds: ["a"] }, /name.*groupId/],
    [
      "submit_output",
      { fields: { count: "number" }, data: [{ count: 1 }, { count: "这是私密输入" }] },
      /data\[1\]\.count.*number/,
    ],
  ] as const) {
    assert.throws(
      () => resolveApp({ name, args }, ctx),
      (error: unknown) => {
        assert.ok(error instanceof AppProblem);
        assert.match(error.message, expected);
        assert.doesNotMatch(error.message, /这是私密输入/);
        return true;
      },
    );
  }
});

test("只记住会新增一份的成功操作，修改状态仅合并同时到达的请求", () => {
  assert.ok(
    keepAppResult({
      name: "schedule_task",
      args: { text: "汇总", cadence: { kind: "daily", time: "09:00" } },
    }),
  );
  assert.ok(!keepAppResult({ name: "schedule_task", args: { scheduleId: "a", quiet: true } }));
  assert.ok(keepAppResult({ name: "queue", args: { taskId: "a", action: "add", text: "继续" } }));
  assert.ok(
    !keepAppResult({
      name: "queue",
      args: { taskId: "a", action: "edit", queueId: "b", text: "继续" },
    }),
  );
  assert.ok(keepAppResult({ name: "manage_group", args: { action: "create", name: "售后" } }));
  assert.ok(!keepAppResult({ name: "group_tasks", args: { taskIds: ["a"], name: "售后" } }));
  assert.ok(!keepAppResult({ name: "update_task", args: { taskId: "a", pinned: true } }));
});
test("定时和派出任务不能继续开任务，说明原因并指向帮手", () => {
  for (const name of ["launch_tasks", "handoff_copy"]) {
    assert.throws(
      () => resolveApp({ name, args: {} }, { ...ctx, assigned: true }),
      /定时.*AI.*delegate.*帮手/,
    );
  }
});

test("旁边问、帮手和通知不显示跨项目参数，猜短编号也不能访问", () => {
  for (const restricted of [
    { ...ctx, mode: "side" as const },
    { ...ctx, mode: "helper" as const },
    { ...ctx, mode: "notify" as const },
    { ...ctx, notification: true },
  ]) {
    assert.ok(!names(restricted).includes("list_projects"));
    assert.doesNotMatch(JSON.stringify(resolveApp({ name: "list_tasks" }, restricted)), /project/);
    assert.throws(
      () => resolveApp({ name: "list_tasks", args: { project: "p123" } }, restricted),
      /本项目/,
    );
  }
  assert.match(JSON.stringify(resolveApp({ name: "list_tasks" }, ctx)), /list_projects/);
});

test("工作流说明给出完整结构，自动任务和只读轮次不能再派流程", () => {
  const service = { ...ctx, services: new Set(["flows"]) };
  assert.ok(names(service).includes("write_flow"));
  assert.ok(!names({ ...service, assigned: true }).includes("write_flow"));
  assert.ok(!names({ ...service, mode: "plan" }).includes("run_flow"));
  for (const name of [
    "write_flow",
    "edit_flow",
    "run_flow",
    "read_flow",
    "stop_flow",
    "retry_flow",
  ]) {
    const help = resolveApp({ name }, service);
    assert.ok("help" in help);
    assert.match(JSON.stringify(help.help), /input/);
  }
});
