import assert from "node:assert/strict";
import { test } from "node:test";
import { modelPrice, priceBand, quote } from "../src/prices.ts";

test("按每次调用选价格，只拿到整轮合计时按基础价", () => {
  const model = modelPrice("codex", "gpt-6.3-astra");
  assert.equal(priceBand("codex", 272000, true), "short");
  assert.equal(priceBand("codex", 272001, true), "long");
  assert.equal(priceBand("claude", 100000, true), "short");
  assert.equal(priceBand("claude", 100001, true), "long");
  assert.equal(quote(model, priceBand("codex", 272001, false), 272001, 0, 100, 0)?.cost, 2.180008);
  assert.deepEqual(quote(model, "long", 1e6, 5e5, 1e5, 2e5), { cost: 15.2, saved: 7.6 });
  assert.deepEqual(
    quote(modelPrice("claude", "claude-sonnet-5-5"), "unknown", 1e6, 5e5, 1e5, 2e5),
    {
      cost: 2.15,
      saved: 0.95,
    },
  );
});

test("只认官方型号和对应的 AI，缓存写入没有单价时不猜", () => {
  for (const [agent, model] of [
    ["codex", "gpt-6.3-astra-test"],
    ["codex", "GPT-6.3 Astra"],
    ["custom", "gpt-6.3-astra"],
    ["claude", "sonnet"],
    ["claude", "gpt-5.4"],
    ["claude", "constructor"],
  ] as const)
    assert.equal(modelPrice(agent, model), undefined);
  assert.equal(quote(modelPrice("codex", "gpt-5.4"), "short", 100, 0, 10, 5), undefined);
});

test("快速档的输入、输出、缓存都按对应倍率，只给已公布的档位计价", () => {
  const codex = modelPrice("codex", "gpt-6.2-sol");
  assert.equal(quote(codex, "short", 1e6, 0, 0, 0, "fast")?.cost, 4);
  assert.equal(quote(codex, "long", 1e6, 0, 0, 0, "ultrafast")?.cost, 12);
  assert.equal(quote(modelPrice("codex", "gpt-5.5"), "long", 1e6, 0, 0, 0, "fast"), undefined);
  assert.deepEqual(
    quote(modelPrice("claude", "claude-opus-5-6"), "short", 1e6, 5e5, 1e5, 2e5, "fast"),
    { cost: 8.6, saved: 3.8 },
  );
  assert.equal(
    quote(modelPrice("claude", "claude-sonnet-5-5"), "short", 1e6, 0, 0, 0, "fast"),
    undefined,
  );
});

test("官方未列缓存读取价时普通调用仍有花费，省下的金额未知，缺写入量不按普通输入猜价", () => {
  const pro = modelPrice("codex", "gpt-5.5-pro");
  assert.deepEqual(quote(pro, "short", 1e6, 0, 1e6, 0), { cost: 210, saved: undefined });
  assert.equal(quote(pro, "short", 1e6, 1, 1e6, 0), undefined);
  assert.equal(
    quote(modelPrice("claude", "claude-opus-5-6"), "short", 500, 100, 10, undefined),
    undefined,
  );
});
