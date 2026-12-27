/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Approval, EngineEvent, Response } from "@olivercode/contracts";
import { issue, once } from "../../composer/model.ts";
import { sceneRoute } from "../../mock/client.ts";
import { MockEngine } from "../../mock/engine.ts";
import { fields, initialValues, primaryOption, textAnswer, validate, visible } from "./schema.ts";

test("信息不全只突出一次拒绝，不编造转接器没有的选项", () => {
  const a = Approval.parse({
    requestId: "r",
    status: "pending",
    title: "命令",
    options: [{ optionId: "x", kind: "allow_once", name: "一次" }],
  });
  assert.ok(a.detailsMissing);
  assert.equal(primaryOption(a), undefined);
  a.options.push({ optionId: "拒绝编号", kind: "reject_once", name: "拒绝" });
  assert.equal(primaryOption(a)?.optionId, "拒绝编号");
  assert.equal(primaryOption({ ...a, detailsMissing: false })?.optionId, "x");
  assert.equal(visible("a\u202eb\r\nc"), "a\\u202eb\nc");
});
test("按字段校验枚举、布尔、数字、长度和多选，不执行输入里的表达式", () => {
  const input = fields({
    type: "object",
    properties: {
      style: { type: "string", oneOf: [{ const: "plain", title: "简洁" }] },
      count: { type: "integer", minimum: 1, maximum: 3 },
      flag: { type: "boolean", default: false },
      p: { type: "array", minItems: 1, items: { anyOf: [{ const: "x", title: "甲" }] } },
      s: { type: "string", maxLength: 1 },
    },
    required: ["style", "flag", "count", "p"],
  });
  assert.ok(input);
  const values = { ...initialValues(input), count: "2", style: "plain", p: ["x"], s: "🧵" };
  assert.deepEqual(validate(input, values), {
    answer: { count: 2, style: "plain", p: ["x"], flag: false, s: "🧵" },
  });
  for (const [key, bad] of Object.entries({
    count: 1.5,
    style: "wrong",
    p: ["z"],
    s: "两个",
    flag: "false",
  }))
    assert.deepEqual(validate(input, { ...values, [key]: bad }), { invalid: key });
  assert.equal(fields({ properties: { unrecognized: { type: "object" } } }), undefined);
  assert.deepEqual(validate(input, {}), { invalid: "style" });
});
test("原型的任务与弹层场景都有能通过合同校验的对话", async () => {
  for (const scene of "backup run steer approve vague ask done find rewind queue stopped limit failed paused lost signin popmod popperm popswap recover".split(
    " ",
  )) {
    const engine = new MockEngine(scene, false, true);
    const route = sceneRoute(scene);
    assert.ok(route?.page === "task");
    const r = Response.parse(await engine.request({ type: "conversation", taskId: route.taskId }));
    assert.ok(r.type === "conversation" && r.entries.length);
    assert.ok(r.turns.some((t) => t.turnId === r.task.turnId));
  }
});
test("快速点击同意只发一次，同编号重试不重复事件，错误选项和旧请求都拒绝", async () => {
  const e = new MockEngine("approve");
  const events: EngineEvent[] = [];
  e.subscribe((event) => events.push(EngineEvent.parse(event)));
  const cmd = { type: "approve", taskId: "inv", optionId: "once", requestId: "inv-q" } as const;
  await assert.rejects(issue(e, { ...cmd, optionId: "absent" }), /unknown_option/);
  let sent = 0;
  const submit = () =>
    once(e, "q", async () => {
      sent++;
      await issue(e, cmd, "go");
    });
  await Promise.all([submit(), submit()]);
  assert.equal(sent, 1);
  await issue(e, cmd, "go");
  assert.deepEqual(
    events.map((x) => x.type),
    ["entry", "task", "turn", "receipt", "receipt"],
  );
  await assert.rejects(issue(e, { ...cmd, optionId: "no" }, "go"), /command_id_reused/);
  await assert.rejects(issue(e, cmd), /stale_request/);
  await issue(e, { type: "stop", taskId: "inv" });
});
test("自动演示按行更新同一工具，完成后才启动下一个任务，断线后按序重放", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const e = new MockEngine("run");
  const events: EngineEvent[] = [];
  e.subscribe((x) => events.push(EngineEvent.parse(x)));
  for (let i = 0; i < 100; i++) context.mock.timers.tick(800);
  const done = events.findIndex(
    (x) => x.type === "task" && x.task.taskId === "form" && x.task.state === "completed",
  );
  assert.ok(done > 0);
  assert.ok(
    events.findIndex(
      (x) => x.type === "task" && x.task.taskId === "menu" && x.task.state === "running",
    ) > done,
  );
  const ids = events.flatMap((x) =>
    x.type === "entry" && x.entry.kind === "tool" && x.entry.title.endsWith("预约表单.js")
      ? [x.entry.entryId]
      : [],
  );
  assert.ok(ids.length > 10);
  assert.equal(new Set(ids).size, 1);
  const replay = await e.request({ type: "events", after: 4, limit: 10 });
  assert.ok(replay.type === "events" && !replay.resetRequired);
  assert.deepEqual(replay.events, events.slice(4, 14));
});
test("输入框只把能明确对应单个字段的文字作为回答，其他内容不冒充选项", () => {
  const q = {
    requestId: "q",
    status: "pending" as const,
    message: "选一个",
    schema: {
      properties: { style: { type: "string", oneOf: [{ const: "formal", title: "正式" }] } },
    },
  };
  assert.deepEqual(textAnswer(q, "正式"), { style: "formal" });
  assert.equal(textAnswer(q, "别的风格"), undefined);
  assert.deepEqual(
    textAnswer({ ...q, schema: { properties: { a: { type: "string" } } } }, "原文"),
    { a: "原文" },
  );
  assert.equal(
    textAnswer(
      { ...q, schema: { properties: { a: { type: "string" }, b: { type: "string" } } } },
      "原文",
    ),
    undefined,
  );
});
