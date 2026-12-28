/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { Entry, Task } from "@olivercode/contracts";
import { renderMessage } from "@olivercode/render";
import { mockPage } from "../mock/pages.ts";
import { visibleMatch } from "../pages/task/find.ts";
import { timeline } from "../pages/task/timeline.ts";
import { expressionPage, prepare } from "./expressions.ts";

const formula = "$p_i$";
const flow = "```mermaid\nflowchart LR\nA --> B\n```";
test("分页显示跨页公式和流程图各一次，按页取回原文不丢字、不重复", () => {
  const page = 16384;
  const raw = `${"甲".repeat(page - 1)}${formula}\n${"乙".repeat(page - 9)}\n${flow}\n后续`;
  const { terms } = prepare(raw);
  const parts = [0, 1, 2].flatMap((i) => expressionPage(raw, terms, i * page, (i + 1) * page));
  assert.deepEqual(
    parts.flatMap((p) => (typeof p === "string" ? [] : [p.source])),
    [formula, flow],
  );
  assert.equal(parts.map((p) => (typeof p === "string" ? p : p.source)).join(""), raw);
});

test("旧页命中图表说明后能回到原条目，折叠和只看结果均保留图表与最终回答", () => {
  const base = { taskId: "t", turnId: "a", at: 100 };
  const chart = Entry.parse({
    ...base,
    entryId: "chart",
    messageId: "chart-m",
    ...renderMessage({
      kind: "bars",
      title: "交付",
      alt: "五件准时交付",
      items: [{ label: "甲", value: 5 }],
    }),
  });
  const tool = Entry.parse({
    ...base,
    entryId: "op",
    kind: "tool",
    toolCallId: "op",
    title: "读取表格",
    status: "completed",
    paths: [],
    diffs: [],
  });
  const entries = [
    chart,
    tool,
    ...[formula, "\n\n", flow].map((text, i) =>
      Entry.parse({
        ...base,
        entryId: String(i),
        messageId: "text",
        kind: "message",
        role: "assistant",
        text,
      }),
    ),
    ...Array.from({ length: 200 }, (_, i) =>
      Entry.parse({
        ...base,
        entryId: `new${i}`,
        messageId: `new${i}`,
        kind: "message",
        role: "user",
        text: "新问题",
      }),
    ),
  ];
  const task = Task.parse({
    taskId: base.taskId,
    turnId: base.turnId,
    state: "completed",
    projectDir: "D:\\样例",
    workDir: "D:\\样例",
    agentId: "test",
    quota: { kind: "unknown" },
    createdAt: 1,
    updatedAt: 100,
  });
  const view = { entries, turns: [], task, queue: [] };
  const matches = [{ entryId: "chart", count: 1 }];
  const recent = mockPage(view, { limit: 60 }).entries;
  assert.deepEqual(visibleMatch(matches, 0, timeline(recent, [], "folded"), recent), {
    target: "chart",
  });
  const before = mockPage(view, { limit: 60, cursor: "chart", direction: "around" }).entries;
  for (const mode of ["all", "folded", "result", "failed"] as const) {
    const rows = timeline(before, [], mode);
    assert.deepEqual(visibleMatch(matches, 0, rows, before), { match: { row: 0, occurrence: 0 } });
    const first = rows[0];
    assert.ok(first?.kind === "message" && first.entry.visual?.alt === "五件准时交付");
    assert.ok(first.text.includes(first.entry.visual.alt));
    assert.ok(rows.some((r) => r.kind === "message" && r.text === `${formula}\n\n${flow}`));
  }
});
