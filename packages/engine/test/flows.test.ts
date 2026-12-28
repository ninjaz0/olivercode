import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  FlowDefinition,
  FlowRun,
  FlowSummary,
  FlowsApi,
  type ForgeDetail,
  type ForgePull,
  type IssueSummary,
} from "@olivercode/contracts";
import { type Script, trace } from "@olivercode/testing-agent";
import type { FlowOptions } from "../../schedules/src/flows/actions.ts";
import { createFlows } from "../../schedules/src/flows/index.ts";
import { FlowStore } from "../../schedules/src/flows/store.ts";
import { fixture, temporary } from "./fixture.ts";

async function setup(
  t: TestContext,
  script: Script = { turns: [[{ op: "text", text: "做完了" }]] },
  readers: Pick<FlowOptions, "issues" | "forge"> = {},
) {
  const files = temporary(t);
  files.root = realpathSync.native(files.root);
  const f = await fixture(t, script, 3, files);
  await f.trust();
  let now = Date.now();
  const open = async () => {
    const service = createFlows({
      file: join(f.root, "flows.sqlite"),
      engine: f.engine,
      ...readers,
      clock: { now: () => now, after: () => () => {} },
      trusted: async (dir) => dir === f.projectDir,
      exclusive: f.engine.git.exclusive,
    });
    await service.start();
    files.cleanup.defer(() => service.close());
    return service;
  };
  let service = await open();
  const save = async (steps: unknown, extra = {}, edit?: { flowId: string; revision: number }) =>
    service.handlers.save(
      FlowsApi.methods.save.input.parse({
        projectDir: f.projectDir,
        revision: 0,
        ...edit,
        definition: { title: "试一次", agentId: "test", version: 1, steps, ...extra },
      }),
    );
  async function read(runId: string) {
    return FlowRun.parse(await service.handlers.read({ runId }));
  }
  async function until(runId: string, state: FlowRun["state"]) {
    await t.waitFor(
      async () => {
        service.tick();
        assert.equal((await read(runId)).state, state);
      },
      { timeout: 5000, interval: 15 },
    );
    return read(runId);
  }
  return {
    f,
    save,
    read,
    until,
    get api() {
      return service.handlers;
    },
    async restart() {
      await service.close();
      service = await open();
    },
    async start(flow: { flowId: string; revision: number }, requestId = randomUUID()) {
      return FlowSummary.parse(
        await service.handlers.start({
          flowId: flow.flowId,
          revision: flow.revision,
          requestId,
          input: {},
        }),
      ).runId;
    },
    advance(ms = 0) {
      now += ms;
      service.tick();
    },
  };
}
const wait = { id: "delay", title: "稍等", kind: "wait", forMs: 100 };
const ask = { id: "ask", title: "确认", kind: "ask", question: "继续吗？" };
const ai = { id: "ai", title: "整理", kind: "ai", prompt: "整理表格" };
test("订单汇总，保存新版本和重启不影响旧版，一次提交只能答一回", async (t) => {
  const a = await setup(t, {
    turns: [[{ op: "text", text: '{"表格":"两笔","差额":4,"一致":false}' }]],
  });
  const example = FlowDefinition.parse(
    JSON.parse(readFileSync(new URL("../../../docs/订单汇总.flow.json", import.meta.url), "utf8")),
  );
  const flow = await a.save(example.steps, example);
  const key = randomUUID(),
    id = await a.start(flow, key);
  assert.equal(await a.start(flow, key), id);
  const run = await a.until(id, "waiting");
  assert.equal(run.current, "review");
  const edit = { flowId: flow.flowId, revision: flow.revision };
  await a.save([ask], { title: "改过" }, edit);
  await assert.rejects(a.save([wait], {}, edit));
  await a.restart();
  const [item] = (await a.api.pending({})).items;
  assert.ok(item && item.stepId === "review");
  const answer = { runId: id, token: item.token, action: "continue" } as const;
  await a.api.answer(answer);
  await assert.rejects(a.api.answer(answer));
  const done = await a.until(id, "done");
  assert.equal(done.revision, 1);
  assert.deepEqual(
    done.receipts.map((r) => r.stepId),
    ["total", "check", "review", "send"],
  );
  assert.equal(trace(a.f.agentDir).filter((line) => line === "prompt").length, 2);
});
test("第三步没按约定回答，修订后只从第三步再来", async (t) => {
  const a = await setup(t);
  const steps = [ai, { ...ai, id: "second" }],
    third = { ...ai, id: "third" };
  const flow = await a.save([...steps, { ...third, output: { 差额: "number" } }]);
  const id = await a.start(flow),
    old = await a.until(id, "failed");
  assert.equal(old.reason, "invalid_output");
  const edit = await a.save(
    [...steps, third],
    {},
    { flowId: flow.flowId, revision: flow.revision },
  );
  const retry = await a.api.retry({
    runId: id,
    revision: edit.revision,
    requestId: randomUUID(),
    stepId: third.id,
  });
  const done = await a.until(retry.runId, "done");
  assert.deepEqual(done.receipts.slice(0, 2), old.receipts.slice(0, 2));
  assert.notEqual(done.receipts[2]?.taskId, old.receipts[2]?.taskId);
  assert.equal(trace(a.f.agentDir).filter((line) => line === "prompt").length, 4);
});
test("并发名额、提前消息、超时重试和结束清理都能跨重启", async (t) => {
  const a = await setup(t);
  const flow = await a.save(
    [
      {
        kind: "parallel",
        id: "p",
        title: "一起做",
        actions: [wait, { kind: "signal", channel: "done", id: "s", title: "等消息" }],
      },
      { ...ask, timeoutMs: 50, intervalMs: 100, retries: 1, onFailure: "end" },
    ],
    { cleanup: { ...ai, id: "clean" } },
  );
  const id = await a.start(flow),
    queued = await a.start(flow);
  await a.api.signal({ flowId: flow.flowId, channel: "done", value: "处理好了", broadcast: false });
  a.advance();
  assert.equal((await a.read(queued)).state, "queued");
  await a.restart();
  a.advance(100);
  const [p] = (await a.api.pending({})).items;
  assert.ok(p);
  a.advance(50);
  await assert.rejects(a.api.answer({ runId: id, token: p.token, action: "continue" }));
  a.advance(100);
  assert.equal((await a.api.pending({})).items.length, 1);
  a.advance(50);
  const done = await a.until(id, "done");
  assert.equal(done.receipts.at(-1)?.stepId, "clean");
  assert.equal(done.receipts.filter((r) => r.stepId === "ask").length, 2);
});
test("命令要看到完整原文，普通回答和别的命令都不会放行", async (t) => {
  const a = await setup(t);
  const command = "echo ok > checked.txt";
  const flow = await a.save([{ kind: "command", id: "cmd", title: "检查", command }]);
  const id = await a.start(flow);
  a.advance();
  const [pending] = (await a.api.pending({})).items;
  assert.ok(pending);
  const answer = { runId: id, token: pending.token, action: "continue" } as const;
  await assert.rejects(a.api.answer(answer));
  await assert.rejects(
    a.api.answer({ ...answer, command: { projectDir: a.f.projectDir, command: "echo ok" } }),
  );
  assert.ok(!existsSync(join(a.f.projectDir, "checked.txt")));
  await a.api.answer({ ...answer, command: { projectDir: a.f.projectDir, command } });
  await a.until(id, "done");
  assert.equal(readFileSync(join(a.f.projectDir, "checked.txt"), "utf8").trim(), "ok");
});
test("选了以后都允许的命令不再停下，改了命令或停用过工作流就重新问", async (t) => {
  const a = await setup(t);
  const command = "echo ok >> checked.txt";
  const steps = (command: string) => [
    { kind: "command" as const, id: "cmd", title: "检查", command },
  ];
  const lines = () =>
    readFileSync(join(a.f.projectDir, "checked.txt"), "utf8").trim().split(/\r?\n/).length;
  const waiting = async () => (await a.api.pending({})).items;
  let flow = await a.save(steps(command));
  const first = await a.start(flow);
  a.advance();
  const [item] = await waiting();
  assert.ok(item);
  await a.api.answer({
    runId: first,
    token: item.token,
    action: "continue",
    command: { projectDir: a.f.projectDir, command, remember: true },
  });
  await a.until(first, "done");
  const second = await a.start(flow);
  a.advance();
  await a.until(second, "done");
  assert.equal(lines(), 2);
  const edit = async (command: string, enabled = true) => {
    flow = await a.api.save({
      flowId: flow.flowId,
      revision: flow.revision,
      projectDir: flow.projectDir,
      definition: FlowDefinition.parse({ ...flow.definition, steps: steps(command) }),
      enabled,
    });
  };
  await edit("echo changed >> checked.txt");
  const third = await a.start(flow);
  a.advance();
  assert.equal((await waiting()).length, 1);
  await a.api.stop({ runId: third });
  await edit(command, false);
  await edit(command);
  await a.start(flow);
  a.advance();
  assert.equal((await waiting()).length, 1);
  assert.equal(lines(), 2);
});
test("递归调用不能保存，取消父流程撤回子流程的问题", async (t) => {
  const a = await setup(t);
  const child = await a.save([ask], { title: "子" });
  const parent = await a.save([{ kind: "call", id: "call", title: "派活", flowId: child.flowId }]);
  await assert.rejects(
    a.save(
      [{ kind: "call", id: "loop", title: "派活", flowId: parent.flowId }],
      { title: "子" },
      { flowId: child.flowId, revision: 1 },
    ),
    /flow_cycle/,
  );
  const id = await a.start(parent);
  a.advance();
  a.advance();
  const [item] = (await a.api.pending({})).items;
  assert.ok(item);
  await a.api.stop({ runId: id });
  assert.equal((await a.read(item.runId)).state, "stopped");
  assert.equal((await a.api.pending({})).items.length, 0);
});

test("只处理新工单，检查期间退出后按原编号继续，外来触发和重试都不会全部不问", async (t) => {
  const scope = { repo: { host: "github.com", owner: "cafe", name: "shop" }, account: "tester" };
  const issue = (key: string): IssueSummary => ({
    ref: {
      tracker: "github",
      host: scope.repo.host,
      account: scope.account,
      scope: "cafe/shop",
      key,
    },
    author: "visitor",
    title: "手机菜单点不了",
    updatedAt: 1,
    state: { id: "open", name: "新建" },
    labels: [],
    assignees: [],
  });
  let issues = [issue("57")],
    polls = 0,
    passed = false;
  const checks: number[] = [];
  const a = await setup(
    t,
    { turns: [[{ op: "text", text: '{"复现":true}' }], [{ op: "text", text: '{"编号":42}' }]] },
    {
      issues: {
        list: async () => {
          polls++;
          return { issues, errors: [], truncated: [] };
        },
      },
      forge: {
        list: async () => ({ pulls: [], more: false, checkedAt: 1 }),
        detail: async ({ number }) => {
          checks.push(number);
          return { state: "open", checks: passed ? "passed" : "running" } as ForgeDetail;
        },
      },
    },
  );
  const flow = await a.save(
    [
      { ...ai, from: ["input.key", "input.title"], output: { 复现: "boolean" } },
      {
        id: "branch",
        kind: "branch",
        title: "能复现吗",
        field: "ai.复现",
        equals: true,
        yes: "fix",
        no: "end",
      },
      { ...ai, id: "fix", title: "修复", output: { 编号: "number" } },
      { id: "checks", title: "等检查", kind: "checks", scope, number: "fix.编号" },
      ask,
    ],
    { permission: "all", trigger: { kind: "issue" } },
  );
  const lookup = { flowId: flow.flowId };
  a.advance();
  await t.waitFor(() => assert.equal(polls, 1));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual((await a.api.history(lookup)).runs, []);
  issues = [issue("58"), ...issues];
  a.advance(60000);
  await t.waitFor(
    () => {
      a.advance();
      assert.ok(checks.length > 0);
    },
    { timeout: 5000 },
  );
  const [first] = (await a.api.history(lookup)).runs;
  assert.ok(first && first.subject === "58" && first.current === "checks");
  const old = await a.read(first.runId);
  assert.equal(old.flow.definition.permission, "edit");
  await a.restart();
  passed = true;
  a.advance(86400000);
  const run = await a.until(first.runId, "waiting");
  assert.deepEqual(checks, [42, 42]);
  assert.equal(run.current, "ask");
  assert.deepEqual(run.receipts.slice(0, 3), old.receipts.slice(0, 3));
  assert.equal((await a.api.history(lookup)).runs.length, 1);
  assert.equal(trace(a.f.agentDir).filter((s) => s === "prompt").length, 2);
  await a.api.stop({ runId: run.runId });
  const retry = await a.api.retry({
    runId: run.runId,
    requestId: randomUUID(),
    revision: 1,
    stepId: "ask",
  });
  assert.equal((await a.read(retry.runId)).flow.definition.permission, "edit");
});

test("关机错过多次只补最近一次，下一次重叠不遮住等待中的任务", async (t) => {
  const a = await setup(t);
  const flow = await a.save([ask], {
    trigger: { kind: "schedule", cadence: { kind: "every", minutes: 5 } },
  });
  const lookup = { flowId: flow.flowId };
  a.advance(3 * 300000);
  const [latest, ...missed] = (await a.api.history(lookup)).runs;
  assert.equal(latest?.state, "waiting");
  assert.deepEqual(
    missed.map((r) => r.reason),
    ["missed", "missed"],
  );
  await a.restart();
  a.advance(300000);
  assert.equal((await a.api.history(lookup)).runs[0]?.reason, "overlap");
  assert.equal((await a.api.list({})).recent[0]?.runId, latest?.runId);
});

test("并行组超时只重试没做完的分支，成功的回答保留", async (t) => {
  const a = await setup(t);
  const flow = await a.save([
    {
      kind: "parallel",
      id: "p",
      title: "一起做",
      actions: [wait, ask],
      timeoutMs: 150,
      retries: 1,
      intervalMs: 50,
    },
  ]);
  const id = await a.start(flow);
  a.advance();
  a.advance(100);
  a.advance(50);
  await a.restart();
  a.advance(50);
  const [pending] = (await a.api.pending({})).items;
  assert.ok(pending);
  await a.api.answer({ runId: id, token: pending.token, action: "continue" });
  const done = await a.until(id, "done");
  assert.deepEqual(
    done.receipts.map((r) => [r.stepId, r.state]),
    [
      ["p", "failed"],
      ["delay", "done"],
      ["ask", "failed"],
      ["p", "done"],
      ["ask", "done"],
    ],
  );
});
test("已记下发送但查不到任务时，重启不再发，核对后仍要提供约定字段", async (t) => {
  const a = await setup(t);
  const flow = await a.save([{ ...ai, output: { 差额: "number" }, retries: 3 }]);
  const id = await a.start(flow);
  // Reproduce a process exit between committing the receipt and receiving the engine reply.
  const db = new FlowStore(join(a.f.root, "flows.sqlite"), Date.now, () => {});
  try {
    const run = db.read(id);
    run.state = "running";
    run.receipts = [
      {
        stepId: "ai",
        attempt: 1,
        token: randomUUID(),
        startedAt: Date.now(),
        taskId: randomUUID(),
        state: "sent",
      },
    ];
    db.tx(() => db.put(run));
  } finally {
    db.db.close();
  }
  await a.restart();
  const run = await a.until(id, "waiting");
  const [r] = run.receipts;
  assert.ok(r && r.state === "unknown");
  await a.restart();
  const answer = { runId: id, token: r.token, action: "done" } as const;
  await assert.rejects(a.api.answer(answer), /invalid_output/);
  await a.api.answer({ ...answer, answer: '{"差额":3}' });
  assert.deepEqual((await a.until(id, "done")).receipts[0]?.result, { 差额: 3 });
  assert.equal(trace(a.f.agentDir).filter((s) => s === "prompt").length, 0);
});

test("新合并请求按标签翻页，读取不完整不记半页，恢复后每个对象只做一次", async (t) => {
  const scope = { repo: { host: "github.com", owner: "cafe", name: "shop" }, account: "tester" };
  let round = 0;
  const pull = (number: number, labels = ["review"]) =>
    ({
      id: String(number),
      number,
      title: "改菜单",
      state: "open",
      author: "tester",
      labels,
    }) as ForgePull;
  const pages: number[] = [];
  const a = await setup(t, undefined, {
    forge: {
      list: async ({ page }) => {
        pages.push(page);
        if (round === 1 && page === 2) throw new Error("offline");
        const pulls = page === 1 ? (round === 0 ? [pull(1)] : [pull(3), pull(2, [])]) : [pull(1)];
        return { pulls, more: page === 1, checkedAt: 1 };
      },
      detail: async () => {
        throw new Error("unexpected_detail");
      },
    },
  });
  const flow = await a.save([{ ...ask, from: ["input.number"] }], {
    trigger: { kind: "pull", scope, label: "review" },
  });
  const poll = async () => {
    a.advance(60000);
    await t.waitFor(() => assert.equal(pages.length, 2));
    assert.deepEqual(pages, [1, 2]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    pages.length = 0;
    round++;
  };
  await poll();
  await poll();
  const history = () => a.api.history({ flowId: flow.flowId });
  assert.equal((await history()).runs.length, 0);
  assert.equal((await a.api.list({})).flows[0]?.problem, "read_failed");
  await poll();
  await poll();
  assert.equal((await a.api.list({})).flows[0]?.problem, undefined);
  assert.deepEqual(
    (await history()).runs.map((r) => r.subject),
    ["#3"],
  );
});
test("运行锁定子流程版本和权限，停止新启动不影响在途调用和跨次取值", async (t) => {
  const a = await setup(t);
  const child = await a.save([{ ...ask, requireAnswer: true, from: ["input.ask_answer"] }], {
    title: "子",
    permission: "all",
  });
  const parent = await a.save([
    { id: "previous", title: "上回的值", kind: "remember", key: "last" },
    { ...ask, requireAnswer: true },
    { id: "save", title: "留给下次", kind: "remember", key: "last", value: "ask.answer" },
    { id: "call", kind: "call", title: "请人确认", flowId: child.flowId, from: ["ask.answer"] },
  ]);
  const id = await a.start(parent);
  await a.until(id, "waiting");
  await a.save([wait], { title: "子" }, { flowId: child.flowId, revision: 1 });
  await a.api.preferences({ enabled: false, skipped: 20 });
  await assert.rejects(a.start(parent), /flows_disabled/);
  const answer = async (runId: string, value: string) => {
    const item = (await a.api.pending({})).items.find((p) => p.runId === runId);
    assert.ok(item);
    await a.api.answer({ runId, token: item.token, action: "continue", answer: value });
  };
  await answer(id, "同意");
  const childId = (await a.read(id)).receipts.at(-1)?.childId;
  assert.ok(childId);
  const pending = await a.until(childId, "waiting");
  assert.equal(pending.revision, 1);
  assert.equal(pending.flow.definition.permission, "ask");
  assert.equal(pending.input.ask_answer, "同意");
  await answer(childId, "核对过");
  assert.match(String((await a.until(id, "done")).receipts.at(-1)?.result?.value), /核对过/);
  await a.api.preferences({ enabled: true, skipped: 20 });
  await a.restart();
  const second = await a.until(await a.start(parent), "waiting");
  assert.equal(second.receipts[0]?.result?.value, "同意");
});
