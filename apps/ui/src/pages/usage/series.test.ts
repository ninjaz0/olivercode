/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "@olivercode/contracts";
import { usageMock } from "../../mock/usage.ts";
import {
  cacheHit,
  chartData,
  format,
  hour,
  metric,
  percent,
  queryFor,
  ranges,
  scale,
  times,
} from "./series.ts";
import { text } from "./text.ts";

const now = new Date(2026, 11, 28, 16, 42, 30, 500);
test("五个时间范围对齐本机日历，堆叠、按周合并和型号小计都能对上总数", () => {
  for (const range of ranges) {
    const q = queryFor(range, now);
    assert.equal(new Date(q.to).getMinutes(), 0);
    assert.equal(new Date(q.to).getHours(), range === 1 ? 17 : 0);
    assert.equal(times(q).length, range === 1 ? 24 : range);
    const report = usageMock(q, "use");
    assert.deepEqual(Response.parse(report), report);
    for (const tokens of [true, false]) {
      const points = chartData(report, q, range, tokens);
      assert.equal(points.length, range === 1 ? 24 : range === 90 ? 13 : range);
      const bars = points.reduce((sum, row) => sum + row.total, 0);
      const total = metric(report.total, tokens, report.prices.cnyPerUsd);
      const models = report.models.reduce(
        (sum, m) => sum + (metric(m.amount, tokens, report.prices.cnyPerUsd) ?? 0),
        0,
      );
      assert.ok(total && Math.abs(bars - total) < 1e-8 && Math.abs(models - total) < 1e-8);
    }
  }
});
test("没用过、这段时间没用、没报告、缺价格和查询失败有不同的展示条件", () => {
  const q = queryFor(14, now);
  const mock = (state: string) => usageMock(q, "use", new URLSearchParams({ usage: state }));
  assert.equal(mock("first").since, undefined);
  assert.ok(mock("empty").since);
  assert.equal(mock("empty").models.length, 0);
  assert.equal(mock("unknown").unknownTurns, 3);
  assert.equal(chartData(mock("unknown"), q, 14, true)[0]?.unknown, 3);
  assert.equal(mock("unpriced").total.cost, undefined);
  const partial = mock("partial");
  assert.equal(partial.unpriced, true);
  assert.equal(partial.cacheSaved, undefined);
  assert.ok(partial.total.cost);
  assert.equal(partial.unknownTurns, 2);
  assert.equal(chartData(partial, q, 14, false)[0]?.values.get("anti"), undefined);
  assert.ok(chartData(partial, q, 14, true)[0]?.values.get("anti"));
  assert.throws(() => mock("error"), /mock_usage_failed/);
});

test("重复小时读得出区别，跨夏令时仍分 24 小时或指定的天数", (t) => {
  const original = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const end = new Date(2026, 10, 1, 10);
  const q = queryFor(1, end);
  const points = chartData(usageMock(q, "use"), q, 1, false);
  assert.equal(q.to - q.from, 24 * hour);
  assert.equal(new Set(points.map((r) => r.label)).size, 24);
  const fall = queryFor(7, end);
  assert.equal(fall.to - fall.from, 169 * hour);
  const spring = queryFor(7, new Date(2026, 2, 8, 12));
  assert.equal(spring.to - spring.from, 167 * hour);
  assert.equal(times(spring).length, 7);
  assert.equal(times(fall).length, 7);
});

test("缺明细时还能用总量，算不出的数字和很小的正数不显示为零", () => {
  const amount = { input: 20, cached: 2, output: 30, totalTokens: 122, incomplete: true };
  assert.equal(metric(amount, true, 7), 122);
  assert.equal(cacheHit(amount), text.notKnown);
  assert.equal(format(metric(amount, false, 7), false), text.noCost);
  assert.equal(format(0.0001, false), text.less);
  assert.equal(format(0, false), "¥0.0");
  assert.equal(format(0.01, true), "<1");
  assert.equal(format(1200000, true), "1.2 百万");
  assert.equal(percent(1, 201), "<1%");
  assert.equal(percent(0, 0), "—");
  assert.equal(percent(999, 1000), ">99%");
  for (const n of [0, 1, 9, 75, 10201, 989899]) {
    const { top, ticks } = scale(n, true);
    assert.ok(top > 0 && top >= n);
    assert.ok(ticks.every(Number.isInteger));
    assert.ok(ticks.length <= 5);
  }
});
