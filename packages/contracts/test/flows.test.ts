import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FlowDefinition, readFlowOutput } from "../src/index.ts";

const example = JSON.parse(
  readFileSync(new URL("../../../docs/订单汇总.flow.json", import.meta.url), "utf8"),
);
test("店长例子按合计走两条路线，结构不对的回答不能当成功", () => {
  const { steps, permission } = FlowDefinition.parse(example);
  assert.equal(permission, "ask");
  const [total, check] = steps;
  assert.ok(total?.kind === "ai" && check?.kind === "branch");
  for (const 一致 of [true, false]) {
    const result = readFlowOutput(
      total,
      JSON.stringify({ 表格: "两笔", 差额: 一致 ? 0 : 8, 一致 }),
    );
    assert.equal(result?.一致 === check.equals ? check.yes : check.no, 一致 ? "send" : "review");
  }
  for (const wrong of ["", "没问题", '{"一致":true}', '{"一致":"true","表格":"两笔","差额":0}'])
    assert.equal(readFlowOutput(total, wrong), undefined);
});
test("不接受坏版本、重复编号、跨步循环、类型错误、任意代码和并行内部的前后依赖", () => {
  const [a, b, c] = example.steps;
  for (const steps of [
    [a, a],
    [a, { ...b, no: "total" }],
    [a, { ...b, no: "end", yes: "end", equals: "yes" }],
    [c],
    [{ ...a, script: "x" }],
    [{ kind: "parallel", id: "p", title: "一起", actions: [a, c] }],
  ]) {
    assert.equal(FlowDefinition.safeParse({ ...example, steps }).success, false);
  }
  assert.equal(FlowDefinition.safeParse({ ...example, version: 2 }).success, false);
});

test("启动字段必须存在，识别凭证时不拦普通的字段名和说明", () => {
  const hook = { kind: "hook", fields: [{ path: "tokenCount", name: "数量" }] };
  const step = {
    kind: "ai",
    id: "read",
    title: "检查 token 数量",
    prompt: "不要泄露密码",
    from: ["input.数量"],
  };
  const check = (override: object) =>
    FlowDefinition.safeParse({ ...example, trigger: hook, steps: [{ ...step, ...override }] })
      .success;
  assert.ok(check({}));
  assert.equal(check({ from: ["input.名称"] }), false);
  assert.equal(check({ prompt: `Bearer ${"x".repeat(32)}` }), false);
  assert.equal(check({ output: { error: "number" } }), false);
});
