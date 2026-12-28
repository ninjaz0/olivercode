import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentFactory } from "@olivercode/agents";
import type { Entry } from "@olivercode/contracts";
import { testingAgent, trace } from "@olivercode/testing-agent";
import { testingTools } from "../../testing-agent/src/mcp.ts";
import { fixture, temporary } from "./fixture.ts";

const mcp = {
  command: process.execPath,
  script: fileURLToPath(new URL("../../mcp/src/bridge.ts", import.meta.url)),
};
const bars = {
  kind: "bars",
  title: "出货量",
  alt: "本月已交付五件",
  items: [{ label: "蓝色", value: 5 }],
};
const html = {
  kind: "html",
  title: "编号",
  alt: "样品",
  html: "<table><tr><td>00004</td></tr></table>",
};
const chart = { op: "mcp", name: "html_render", args: bars } as const;
const formula = "$a+b$\n\n```mermaid\nflowchart LR\nA --> B\n```";
const visual = (row: Entry) => row.kind === "message" && !!row.visual;

test("画图只写当前轮，重复提交只广播一次，搜索、分页、复制和重启保留内容", async (t) => {
  const f = await fixture(
    t,
    {
      mcp: true,
      turns: [
        [
          { op: "text", text: "开始核对" },
          { ...chart, count: 3 },
          { ...chart, args: { ...html, html: "X".repeat(16385) } },
          { ...chart, args: { ...bars, taskId: "other" } },
          { ...chart, args: { ...html, html: "<table><script></script></table>" } },
          { ...chart, args: html },
          { op: "text", text: formula },
          ...Array.from({ length: 64 }, () => ({ op: "text" as const, text: "后续" })),
        ],
        [chart],
      ],
    },
    2,
    undefined,
    { mcp },
  );
  const events: Entry[] = [];
  t.after(
    f.engine.subscribe((event) => {
      if (event.type === "entry" && visual(event.entry)) events.push(event.entry);
    }),
  );
  await f.trust();
  await f.create();
  const first = await f.wait("completed");
  const rows = first.entries.filter(visual);
  assert.deepEqual(events, rows);
  assert.equal(rows.length, 2);
  const [a, b] = rows;
  assert.ok(a?.kind === "message" && b?.kind === "message");
  assert.deepEqual(a.visual, bars);
  assert.equal(a.role, "assistant");
  assert.equal(a.taskId, first.task.taskId);
  assert.equal(a.turnId, first.task.turnId);
  assert.ok(a.messageId && b.messageId && a.messageId !== b.messageId);
  assert.notEqual(a.entryId, b.entryId);
  assert.deepEqual(b.visual, {
    kind: "table",
    title: html.title,
    alt: html.alt,
    rows: [["00004"]],
  });
  assert.ok(!JSON.stringify(first).includes("<table>"));
  assert.equal(trace(f.agentDir).filter((s) => s === "mcp html_render denied").length, 3);
  const latest = await f.send({ type: "conversation", taskId: "t", page: { limit: 60 } });
  assert.ok(latest.type === "conversation" && latest.page?.older && !latest.entries.some(visual));
  await f.reopen();
  assert.deepEqual(await f.send({ type: "find", taskId: "t", text: bars.alt }), {
    type: "find",
    matches: [{ entryId: a.entryId, count: 1 }],
  });
  const around = await f.send({
    type: "conversation",
    taskId: "t",
    page: { direction: "around", cursor: a.entryId, limit: 10 },
  });
  assert.ok(around.type === "conversation");
  assert.deepEqual(around.entries.filter(visual), rows);
  const math = around.entries.find((e) => e.kind === "message" && e.text === formula);
  assert.ok(math);
  for (const [entryId, text] of [
    [a.entryId, "出货量\n本月已交付五件\n蓝色\t5"],
    [b.entryId, "编号\n样品\n00004"],
  ] as const)
    assert.deepEqual(await f.send({ type: "reply", taskId: "t", entryId }), {
      type: "reply",
      text,
    });
  const reply = await f.send({ type: "reply", taskId: "t", entryId: math.entryId });
  assert.ok(
    reply.type === "reply" && reply.text.includes(formula) && !reply.text.includes(bars.alt),
  );
  await f.send({ type: "send", taskId: "t", commandId: "again", text: "再画一次" });
  const next = await f.wait("completed");
  const drawings = next.entries.filter(visual);
  assert.equal(drawings.length, 3);
  assert.equal(drawings.at(-1)?.turnId, next.task.turnId);
  assert.notEqual(next.task.turnId, first.task.turnId);
});

test("只读方案不能发布图表", async (t) => {
  const f = await fixture(
    t,
    {
      mcp: true,
      turns: [],
      planTurn: [chart, { op: "exitPlan", text: "先读文档" }],
    },
    2,
    undefined,
    { mcp },
  );
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    agentId: "test",
    projectDir: f.projectDir,
    commandId: "plan",
    text: "看看",
    mode: "plan",
  });
  assert.ok(!(await f.wait("completed")).entries.some(visual));
  assert.ok(trace(f.agentDir).includes("mcp html_render denied"));
});

for (const revoked of [false, true]) {
  test(`${revoked ? "撤销信任" : "轮次结束"}后，原连接不能补发图表`, async (t) => {
    // Keep the fake ACP client and its real stdio bridge independently controllable.
    const temp = temporary(t);
    const base = testingAgent(join(temp.root, "bound"), {
      mcp: true,
      turns: [[{ op: "question" }]],
    });
    let tools: ReturnType<typeof testingTools>;
    const fake: AgentFactory = (cwd, emit, options) => {
      const agent = base(cwd, emit, options);
      const bind = agent.bindTools?.bind(agent);
      agent.bindTools = (binding) =>
        bind?.(async () => {
          tools = testingTools([await binding()]);
          return undefined;
        });
      return agent;
    };
    const f = await fixture(t, { turns: [] }, 2, temp, { mcp, agents: new Map([["test", fake]]) });
    t.after(() => tools?.close());
    await f.trust();
    await f.create();
    const pending = await f.wait("awaiting_answer");
    const ask = pending.entries.find((e) => e.kind === "question");
    assert.ok(tools && ask?.kind === "question");
    assert.deepEqual(await tools.call(chart.name, bars), { ok: true });
    if (revoked) {
      await f.send({ type: "untrust", commandId: "revoke", projectDir: f.projectDir });
      await f.wait("stopped");
    } else {
      await f.send({
        type: "answer",
        commandId: "answer",
        taskId: "t",
        requestId: ask.question.requestId,
        answer: { name: "样品" },
      });
      await f.wait("completed");
    }
    assert.equal(await tools.call(chart.name, html), undefined);
    assert.equal((await f.conversation()).entries.filter(visual).length, 1);
  });
}

test("新图形通过本机工具写入对话，重开保留；不支持的网页不落库", async (t) => {
  const examples = [
    {
      ...bars,
      kind: "line",
      items: [
        { label: "甲", value: -1 },
        { label: "乙", value: 2 },
      ],
    },
    { ...bars, kind: "pie" },
    { title: "流程", alt: "提交后等待确认", kind: "flow", steps: ["提交", "确认"] },
    {
      ...html,
      kind: "page",
      html: "<details><summary>季度简报</summary><p>门店增长</p></details>",
    },
    { ...html, kind: "page", html: "<script>shouldNotAppear()</script>" },
  ];
  const f = await fixture(
    t,
    { mcp: true, turns: [examples.map((args) => ({ ...chart, args }))] },
    2,
    undefined,
    { mcp },
  );
  await f.trust();
  await f.create();
  const conversation = await f.wait("completed");
  const rows = conversation.entries.filter(visual);
  assert.deepEqual(
    rows.map((e) => e.kind === "message" && e.visual?.kind),
    ["line", "pie", "flow", "page"],
  );
  assert.doesNotMatch(JSON.stringify(conversation), /shouldNotAppear|<details>/);
  await f.reopen();
  const saved = await f.send({ type: "conversation", taskId: "t" });
  assert.ok(saved.type === "conversation");
  assert.deepEqual(saved.entries.filter(visual), rows);
});

test("网页预览默认保留 30 天，永久保留可切换，清理不重复索引、不删除对话文字", async (t) => {
  const f = await fixture(
    t,
    {
      mcp: true,
      turns: [
        [
          chart,
          { ...chart, args: html },
          { ...chart, args: { ...html, kind: "page", html: "<h1>临时简报</h1>" } },
        ],
      ],
    },
    2,
    undefined,
    { mcp },
  );
  await f.trust();
  await f.create();
  const before = await f.wait("completed");
  const x = before.entries.find(visual);
  assert.ok(x?.kind === "message" && x.visual);
  const query = { type: "reply", taskId: "t", entryId: x.entryId } as const;
  const text = await f.send(query);
  const now = Date.now();
  let days = 29;
  t.mock.method(Date, "now", () => now + days * 86400000);
  await f.send({ type: "cleanup", commandId: "recent" });
  assert.equal((await f.conversation()).entries.filter(visual).length, 3);
  await f.engine.updateSettings({ keepPreviewDays: 0, keepStepsDays: 30 });
  days = 35;
  await f.send({ type: "cleanup", commandId: "forever" });
  assert.equal((await f.conversation()).entries.filter(visual).length, 3);
  await f.engine.updateSettings({ keepPreviewDays: 30, keepStepsDays: 0 });
  await f.send({ type: "cleanup", commandId: "repeat" });
  assert.equal((await f.conversation()).entries.filter(visual).length, 0);
  assert.deepEqual(await f.send(query), text);
  const events = await f.send({ type: "events", after: 0, limit: 1000 });
  assert.ok(
    events.type === "events" && !events.events.some((e) => e.type === "entry" && visual(e.entry)),
  );
});
