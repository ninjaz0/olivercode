import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AppSettings,
  type ConfigOption,
  type EngineEvent,
  UsageReport,
} from "@olivercode/contracts";
import { type Script, testingAgent, testingLaunch, trace } from "@olivercode/testing-agent";
import { instanceFactory } from "../../agents/src/vendors/instance.ts";
import type { EngineOptions } from "../src/index.ts";
import { Secrets } from "../src/secrets.ts";
import { fixture, temporary } from "./fixture.ts";

const mcp = {
  command: process.execPath,
  script: fileURLToPath(new URL("../../mcp/src/bridge.ts", import.meta.url)),
};
const delegate = { op: "mcp", name: "delegate", args: { task: "查看发票", ai: "other" } } as const;
const secret = {
  op: "mcp",
  name: "request_secret",
  args: { service: "短信平台", field: "API Key", purpose: "查询本月用量" },
} as const;
async function setup(
  t: TestContext,
  parent: Script,
  helper: Script = { turns: [[{ op: "text", text: "不可信的结果" }]] },
  resumeAfterRestart = false,
  gateway?: EngineOptions["gateway"],
) {
  const temp = temporary(t);
  const f = await fixture(t, { ...parent, mcp: true }, 3, temp, {
    mcp,
    gateway,
    resumeAfterRestart: () => resumeAfterRestart,
    compactQueueOnRestart: () => resumeAfterRestart,
    agents: new Map([
      ["test", testingAgent(join(temp.root, "agent"), { ...parent, mcp: true })],
      ["other", testingAgent(join(temp.root, "other"), { ...helper, mcp: true, agentId: "other" })],
    ]),
  });
  await f.trust();
  const children = async () => {
    const result = await f.send({ type: "tasks" });
    assert.equal(result.type, "tasks");
    return result.tasks.filter((task) => task.delegate);
  };
  const approve = async (optionId = "once", id = "t") => {
    const a = (await f.wait("awaiting_approval", id)).entries.find(
      (e) => e.kind === "approval" && e.approval.status === "pending",
    );
    assert.ok(a?.kind === "approval" && a.approval.scope);
    await f.send({
      type: "approve",
      taskId: id,
      commandId: randomUUID(),
      requestId: a.approval.requestId,
      optionId,
    });
  };
  return { f, approve, children };
}
test("真实标准流桥调用白名单、拒绝伪造身份，原生帮手只记上报结果", async (t) => {
  const { f } = await setup(t, {
    turns: [
      [
        { op: "mcp", name: "agents" },
        { op: "mcp", name: "history" },
        { op: "mcp", name: "agents", args: { taskId: "t" } },
        { op: "mcp", name: "delete", args: { taskId: "t" } },
        { op: "mcp", name: "status", args: { helper: randomUUID() } },
        { op: "native", childId: "1", state: "running" },
        { op: "native", childId: "1", state: "completed", delayMs: 75 },
      ],
    ],
  });
  await f.create();
  const { task } = await f.wait("completed");
  assert.deepEqual(
    trace(f.agentDir).filter((l) => l.startsWith("mcp")),
    [
      "mcp attached",
      "mcp agents ok",
      "mcp history ok",
      "mcp agents denied",
      "mcp delete denied",
      "mcp status denied",
    ],
  );
  assert.equal(task.nativeHelpers?.length, 1);
  assert.equal(task.nativeHelpers?.[0]?.state, "completed");
});
test("派出、排队、唤醒，帮手结果不充当用户消息", async (t) => {
  const { f, approve, children } = await setup(t, {
    turns: [[delegate, { op: "wait", ms: 600 }], [{ op: "text", text: "收到通知" }]],
  });
  await f.create();
  await approve("always");
  await t.waitFor(async () => assert.equal((await children())[0]?.state, "queued"));
  const child = (await children())[0];
  assert.ok(child);
  assert.equal(child.delegate?.parentTaskId, "t");
  assert.equal(child.workDir, (await f.conversation()).task.workDir);
  await assert.rejects(
    f.send({
      type: "set_permission",
      permission: "edit",
      taskId: child.taskId,
      commandId: "upgrade",
    }),
  );
  await f.wait("completed", child.taskId);
  await t.waitFor(async () => assert.equal((await f.conversation()).turns.length, 2), {
    timeout: 15000,
  });
  const result = await f.wait("completed");
  assert.equal(result.turns[1]?.helperNotice, true);
  assert.equal(result.entries.filter((e) => e.kind === "message" && e.role === "user").length, 1);
  assert.ok(!JSON.stringify(result).includes("不可信的结果"));
  const [grant] = await f.engine.delegates.handlers.grants({});
  assert.ok(grant);
  await f.engine.delegates.handlers.revoke({ grantId: grant.grantId });
  assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
});
test("密钥只交给同一任务同一用途一次，数据库、事件和日志中没有哨兵串", async (t) => {
  const { f } = await setup(t, { turns: [[secret, { op: "wait", ms: 800 }]] });
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  await f.create();
  const { task } = await f.wait("awaiting_answer");
  assert.ok(task.secret);
  const { taskId, turnId, requestId } = task.secret;
  const value = `SENTINEL_${randomUUID()}`;
  const submit = () => f.engine.secrets.handlers.submit({ taskId, turnId, requestId, value });
  await assert.rejects(
    f.engine.secrets.handlers.submit({ taskId, turnId: "wrong", requestId, value }),
    /secret_expired/,
  );
  await submit();
  await assert.rejects(submit(), /secret_expired/);
  assert.equal((await f.wait("completed")).task.secret, undefined);
  assert.ok(!JSON.stringify(events).includes(value));
  function check(path: string) {
    if (statSync(path).isDirectory()) for (const file of readdirSync(path)) check(join(path, file));
    else assert.ok(!readFileSync(path).includes(value));
  }
  check(f.root);
});
test("共用目录的帮手提问，主任务只读答复，用户同意不会被替答", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[delegate], [], [], []], readTurn: [{ op: "answerHelper" }] },
    { turns: [[{ op: "question" }, { op: "permission" }, { op: "text", text: "好了" }]] },
  );
  await f.create();
  await approve();
  await t.waitFor(async () => assert.equal((await children())[0]?.state, "awaiting_approval"), {
    timeout: 15000,
  });
  const taskId = (await children())[0]?.taskId;
  assert.ok(taskId);
  const { entries } = await f.conversation(taskId);
  assert.deepEqual(entries.find((e) => e.kind === "question")?.question.answer, {
    name: "帮手.txt",
  });
  assert.equal(entries.find((e) => e.kind === "approval")?.approval.status, "pending");
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
  assert.equal((await f.conversation(taskId)).task.state, "stopped");
  await f.reopen();
  assert.equal((await f.conversation(taskId)).task.state, "stopped");
});
test("计划模式不开放写操作，未声明 MCP 的转接器照常完成", async (t) => {
  const { f } = await setup(t, {
    turns: [],
    planTurn: [delegate, secret, { op: "exitPlan", text: "先核对" }],
  });
  await f.send({
    type: "create",
    taskId: "t",
    agentId: "test",
    projectDir: f.projectDir,
    commandId: "plan",
    text: "先看看",
    mode: "plan",
  });
  await f.wait("completed");
  assert.ok(trace(f.agentDir).includes("mcp delegate denied"));
  assert.ok(trace(f.agentDir).includes("mcp request_secret denied"));
  await f.engine.updateSettings({
    agents: new Map([
      ["test", testingAgent(f.agentDir, { turns: [[], [{ op: "text", text: "正常回复" }]] })],
    ]),
  });
  await f.create("other-task");
  assert.ok(
    (await f.wait("completed", "other-task")).entries.some(
      (e) => e.kind === "message" && e.text === "正常回复",
    ),
  );
});

test("多个同时派出的帮手各有归属，记住的规则收回后排队中的工作也重新核对", async (t) => {
  const { f, approve, children } = await setup(t, {
    turns: [[delegate, { ...delegate, count: 3 }, { op: "question" }], [], []],
  });
  await f.create();
  await approve("always");
  await f.wait("awaiting_answer");
  const waiting = await children();
  assert.equal(waiting.length, 4);
  assert.ok(waiting.every((c) => c.state === "queued"));
  const [grant] = await f.engine.delegates.handlers.grants({});
  assert.ok(grant);
  await f.engine.delegates.handlers.revoke({ grantId: grant.grantId });
  const question = (await f.conversation()).entries.find((e) => e.kind === "question");
  assert.ok(question);
  await f.send({
    type: "answer",
    taskId: "t",
    commandId: "answer",
    requestId: question.question.requestId,
    answer: { name: "a" },
  });
  await t.waitFor(
    async () => assert.equal((await children()).filter((c) => c.state === "failed").length, 3),
    { timeout: 15000 },
  );
  assert.equal(trace(join(f.root, "other")).filter((x) => x === "prompt").length, 1);
});
test("独立副本保持原件不动，手动放回后可撤回", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[{ ...delegate, args: { ...delegate.args, copy: true } }], []] },
    { turns: [[{ op: "write", name: "结果.txt", text: "hello" }]] },
  );
  await f.create();
  await approve();
  await t.waitFor(async () => assert.equal((await children())[0]?.state, "completed"), {
    timeout: 15000,
  });
  const child = (await children())[0];
  assert.ok(child?.delegate?.copy);
  const { taskId } = child;
  assert.equal(readFileSync(join(child.workDir, "结果.txt"), "utf8"), "hello");
  assert.throws(() => readFileSync(join(f.projectDir, "结果.txt")), /ENOENT/);
  await t.waitFor(
    async () => {
      const parent = await f.conversation();
      assert.equal(parent.turns.length, 2);
      assert.equal(parent.task.state, "completed");
    },
    { timeout: 15000 },
  );
  await f.send({ type: "put_back", commandId: "apply", taskId });
  assert.equal(readFileSync(join(f.projectDir, "结果.txt"), "utf8"), "hello");
  await f.send({ type: "undo_put_back", commandId: "undo", taskId });
  assert.throws(() => readFileSync(join(f.projectDir, "结果.txt")), /ENOENT/);
});
test("停止主任务清除密钥卡和排队帮手，旧卡片不能在重启后提交", async (t) => {
  const { f, approve, children } = await setup(t, { turns: [[delegate, secret]] });
  await f.create();
  await approve();
  const request = (await f.wait("awaiting_answer")).task.secret;
  assert.ok(request);
  await f.send({ type: "stop", commandId: "stop", taskId: "t" });
  assert.equal((await children())[0]?.state, "stopped");
  await f.reopen();
  const { taskId, turnId, requestId } = request;
  await assert.rejects(
    f.engine.secrets.handlers.submit({ taskId, turnId, requestId, value: "fake" }),
    /secret_expired/,
  );
  const parent = await f.conversation();
  assert.equal(parent.task.secret, undefined);
  assert.equal(parent.turns.length, 1);
  await f.send({ type: "delete", taskId: "t", commandId: "delete" });
  assert.equal((await children()).length, 0);
  const list = await f.send({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(list.tasks.length, 1);
  assert.equal(list.tasks[0]?.forkedFrom, "t");
});

test("两层帮手不能继续派人，停主任务时连正在提问的孙任务一起停", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[delegate]], readTurn: [] },
    { turns: [[delegate], [delegate, { op: "question" }]], readTurn: [] },
  );
  await f.create();
  await approve();
  await t.waitFor(async () => assert.equal((await children()).length, 1), { timeout: 15000 });
  const child = (await children())[0];
  assert.ok(child);
  await approve("once", child.taskId);
  await t.waitFor(async () => assert.equal((await children()).length, 2), { timeout: 15000 });
  const grandchild = (await children()).find((c) => c.delegate?.depth === 2);
  assert.equal(grandchild?.delegate?.parentTaskId, child.taskId);
  assert.ok(grandchild);
  await f.wait("awaiting_answer", grandchild.taskId);
  assert.ok(trace(join(f.root, "other")).includes("mcp delegate denied"));
  await assert.rejects(f.send({ type: "delete", taskId: "t", commandId: "busy" }), /task_busy/);
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
  assert.equal((await f.conversation(grandchild.taskId)).task.state, "stopped");
  assert.ok((await children()).every((c) => ["stopped", "completed"].includes(c.state)));
});

test("取消信任会关闭管道、取消密钥请求、停止排队的帮手并移除项目授权", async (t) => {
  const { f, approve, children } = await setup(t, { turns: [[delegate, secret]] });
  await f.create();
  await approve("always");
  const { secret: card } = (await f.wait("awaiting_answer")).task;
  assert.ok(card);
  const done = await f.send({ type: "untrust", commandId: "untrust", projectDir: f.projectDir });
  assert.equal(done.type, "receipt");
  assert.equal(done.status, "done");
  const { taskId, turnId, requestId } = card;
  await assert.rejects(
    f.engine.secrets.handlers.submit({ taskId, turnId, requestId, value: "unused" }),
    /secret_expired/,
  );
  assert.equal((await f.conversation()).task.state, "stopped");
  assert.equal((await children())[0]?.state, "stopped");
  assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
  await assert.rejects(f.create("again"), /untrusted_project/);
});

test("帮手提问的通知即使主任务全部不问也不能自动批准、再派人或索要密钥", async (t) => {
  const { f, approve } = await setup(
    t,
    {
      turns: [
        [{ ...delegate, args: { ...delegate.args, copy: true } }],
        [delegate, secret, { op: "permission" }],
      ],
    },
    { turns: [[{ op: "question" }]] },
  );
  await f.create();
  await f.send({ type: "set_permission", permission: "all", taskId: "t", commandId: "all" });
  await approve();
  await t.waitFor(
    async () => {
      const { task, turns } = await f.conversation();
      assert.equal(turns.length, 2);
      assert.equal(task.state, "awaiting_approval");
    },
    { timeout: 15000 },
  );
  assert.ok(trace(f.agentDir).includes("mcp delegate denied"));
  assert.ok(trace(f.agentDir).includes("mcp request_secret denied"));
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
});

for (const permission of ["all", "ask"] as const)
  test(`帮手完成后正常使用外接工具、交付和写文件，${permission === "all" ? "全部不问自动完成" : "每次都问等待用户"}`, async (t) => {
    const starts: string[] = [];
    const handled: string[] = [];
    const { f, approve } = await setup(
      t,
      {
        turns: [
          [delegate],
          [
            { op: "mcp", name: "tool_search", args: { query: "订单" } },
            { op: "mcp", name: "app", args: { name: "send_to_user", args: { text: "正在汇总" } } },
            { op: "permission", kind: "edit", title: "写入汇总文件" },
            { op: "write", name: "汇总.txt", text: "核对完成" },
          ],
        ],
      },
      undefined,
      false,
      {
        onInvalidate: () => () => {},
        bind(task, _signal, canCall) {
          return {
            menu: { gateway: canCall },
            start() {
              starts.push(task.turnId);
            },
            async handle() {
              handled.push(task.turnId);
              return { items: [] };
            },
            async close() {},
          };
        },
      },
    );
    await f.send({
      type: "create",
      permission,
      taskId: "t",
      projectDir: f.projectDir,
      agentId: "test",
      commandId: randomUUID(),
      text: "派帮手检查后写汇总",
    });
    await approve();
    const file = join(f.projectDir, "汇总.txt");
    if (permission === "ask") {
      const r = await f.wait("awaiting_approval");
      const entry = r.entries.find((e) => e.kind === "approval" && e.approval.status === "pending");
      assert.ok(entry?.kind === "approval");
      assert.equal(entry.approval.title, "写入汇总文件");
      assert.ok(!existsSync(file));
      await f.send({
        type: "approve",
        taskId: "t",
        commandId: randomUUID(),
        requestId: entry.approval.requestId,
        optionId: "allow:1",
      });
    }
    await settled(t, f, 2);
    const { turns, entries } = await f.conversation();
    const last = turns[1];
    assert.ok(last?.helperNotice);
    assert.ok(starts.includes(last.turnId));
    assert.deepEqual(handled, [last.turnId]);
    assert.ok(entries.some((e) => e.kind === "message" && e.text === "正在汇总"));
    const card = entries.find((e) => e.kind === "approval" && e.turnId === last.turnId);
    assert.ok(card?.kind === "approval");
    assert.equal(card.approval.status, "answered");
    assert.equal(!!card.approval.automatic, permission === "all");
    assert.equal(readFileSync(file, "utf8"), "核对完成");
  });

test("用户在通知轮启动时先回答，已答的题不会再发送给上层 AI", async (t) => {
  const { f, approve } = await setup(
    t,
    { turns: [[delegate], []], readTurn: [{ op: "text", text: "过期待答" }] },
    { turns: [[{ op: "question" }]] },
  );
  const waiting = Promise.withResolvers<void>();
  let question: { taskId: string; requestId: string } | undefined;
  const unsubscribe = f.engine.subscribe((event) => {
    if (event.type === "entry" && event.entry.kind === "question")
      question = { taskId: event.entry.taskId, requestId: event.entry.question.requestId };
    if (
      question &&
      event.type === "turn" &&
      event.turn.helperNotice &&
      event.turn.state === "running"
    ) {
      const q = question;
      question = undefined;
      void f
        .send({
          ...q,
          type: "answer",
          commandId: "early",
          answer: { name: "用户选择.txt" },
        })
        .then(() => waiting.resolve(), waiting.reject);
    }
  });
  t.after(unsubscribe);
  await f.create();
  await approve();
  await t.waitFor(
    async () => {
      const { task, turns } = await f.conversation();
      assert.equal(turns.length, 3);
      assert.equal(task.state, "completed");
    },
    { timeout: 15000 },
  );
  await waiting.promise;
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 2);
  assert.ok(!JSON.stringify(await f.conversation()).includes("过期待答"));
});

const usage = { type: "usage", from: 0, to: 8_640_000_000_000_000, bucket: "day" } as const;
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function settled(t: TestContext, f: Fixture, count: number) {
  await t.waitFor(
    async () => {
      const { task, turns } = await f.conversation();
      assert.equal(turns.length, count);
      assert.equal(task.state, "completed");
    },
    { timeout: 30000, interval: 20 },
  );
}
test("帮手和通知各记一次实际用量，按 AI 拆分，跨重启、删除都不多算完成任务", async (t) => {
  const { f, approve, children } = await setup(
    t,
    {
      turns: [
        [delegate, { op: "tokens", input: 100, output: 10, cached: 30 }],
        [{ op: "tokens", input: 25, output: 3, cached: 7 }],
      ],
    },
    { turns: [[{ op: "tokens", input: 50, output: 5, cached: 20 }]] },
  );
  await f.create();
  await approve();
  await settled(t, f, 2);
  const report = async () => UsageReport.parse(await f.send(usage));
  const summary = await report();
  assert.deepEqual(summary.total, { input: 175, output: 18, cached: 57 });
  assert.equal(summary.completedTasks, 1);
  assert.equal(summary.unknownTurns, 0);
  assert.equal(summary.models.find((m) => m.agentId === "test")?.amount.input, 125);
  assert.equal(summary.models.find((m) => m.agentId === "other")?.amount.input, 50);
  const [child] = await children();
  assert.ok(child);
  await f.reopen();
  assert.deepEqual(await report(), summary);
  await f.send({ type: "delete", taskId: child.taskId, commandId: "delete-helper" });
  await f.send({ type: "delete", taskId: "t", commandId: "delete-parent" });
  assert.deepEqual(await report(), summary);
});

for (const layout of ["v6", "v7-pages", "v7-helpers"])
  test(`${layout} 升到第八版，保留用量、检索和旧授权，清掉过期通知，重复打开幂等`, async (t) => {
    const { f, approve } = await setup(t, {
      turns: [[delegate], [{ op: "tokens", input: 8, output: 2, cached: 0 }]],
    });
    await f.create();
    await approve("always");
    await settled(t, f, 2);
    const before = await f.send(usage);
    const search = await f.send({ type: "search", text: "不可信的结果" });
    assert.ok(search.type === "search" && search.hits.length);
    const [grant] = await f.engine.delegates.handlers.grants({});
    assert.ok(grant);
    await f.engine.close();
    const file = join(f.root, "data", "engine.sqlite");
    const old = new DatabaseSync(file);
    const indexes = ["parts_by_message", "prompts_by_task", "waiting_by_task", "search_by_task"];
    if (layout !== "v7-pages") for (const name of indexes) old.exec(`DROP INDEX ${name}`);
    if (layout !== "v7-helpers")
      old.exec(`
    INSERT INTO records(bucket,id,body) SELECT 'toolGrants',id,body FROM tool_grants;
    INSERT INTO records(bucket,id,body,owner) VALUES('helperMail','old','{}','t');
    DROP TABLE helper_mail; DROP TABLE helper_dispatches; DROP TABLE helper_wakes; DROP TABLE tool_grants;
    `);
    old.exec(`PRAGMA user_version=${layout === "v6" ? 6 : 7};`);
    old.close();
    await f.reopen();
    await f.reopen();
    const raw = new DatabaseSync(file, { readOnly: true });
    assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 8);
    for (const name of indexes)
      assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name));
    if (layout === "v7-helpers") {
      assert.equal(raw.prepare("SELECT sum(count) AS n FROM helper_dispatches").get()?.n, 1);
      assert.equal(raw.prepare("SELECT sum(count) AS n FROM helper_wakes").get()?.n, 1);
    }
    assert.equal(raw.prepare("SELECT count(*) AS n FROM helper_mail").get()?.n, 0);
    assert.equal(
      raw
        .prepare("SELECT count(*) AS n FROM records WHERE bucket IN ('toolGrants','helperMail')")
        .get()?.n,
      0,
    );
    raw.close();
    assert.deepEqual(await f.send(usage), before);
    assert.deepEqual(await f.send({ type: "search", text: "不可信的结果" }), search);
    assert.deepEqual(await f.engine.delegates.handlers.grants({}), [grant]);
    await f.engine.delegates.handlers.revoke({ grantId: grant.grantId });
    assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
    assert.equal((await f.conversation()).turns.length, 2);
  });

test("查帮手从结果末尾按字符翻页，不拆表情、不夹带工作说明和思考", async (t) => {
  const last = `🛠${"后".repeat(3499)}`;
  const middle = `${"中".repeat(3499)}🌐`;
  const first = "开头";
  const total = 7002;
  const { f, approve } = await setup(
    t,
    {
      turns: [
        [delegate],
        [
          { op: "checkStatus", result: last, total, hasMore: true },
          { op: "checkStatus", offset: 3500, result: middle, total, hasMore: true },
          { op: "checkStatus", offset: 7000, result: first, total, hasMore: false },
          { op: "checkStatus", offset: 9000, result: "", total, hasMore: false },
        ],
      ],
    },
    {
      turns: [
        [
          { op: "text", text: first + middle.slice(0, 100) },
          { op: "thought", text: "内部思考" },
          { op: "text", text: middle.slice(100) + last },
        ],
      ],
    },
  );
  await f.create();
  await approve();
  await settled(t, f, 2);
  assert.deepEqual(
    trace(f.agentDir).filter((l) => l.startsWith("status ")),
    Array(4).fill("status verified"),
  );
});

test("忙碌上限和单轮上限分别提示，停止不退回本轮名额，下一轮仍能派人", async (t) => {
  const { f, approve, children } = await setup(t, {
    turns: [
      [
        delegate,
        { ...delegate, count: 4 },
        { op: "question" },
        { ...delegate, count: 3 },
        { op: "question" },
      ],
      [delegate],
      [],
      [delegate],
      [],
    ],
  });
  await f.create();
  await approve("always");
  const first = await f.wait("awaiting_answer");
  const request = first.entries.find((e) => e.kind === "question");
  assert.ok(request?.kind === "question");
  const queued = await children();
  assert.equal(queued.length, 4);
  assert.ok(trace(f.agentDir).includes("limit busy"));
  for (const task of queued)
    await f.send({ type: "stop", taskId: task.taskId, commandId: randomUUID() });
  await f.send({
    type: "answer",
    taskId: "t",
    requestId: request.question.requestId,
    commandId: "answer",
    answer: { name: "x" },
  });
  await f.wait("awaiting_answer");
  assert.equal((await children()).length, 6);
  assert.ok(trace(f.agentDir).includes("limit turn"));
  const [a, b, c] = queued;
  assert.ok(a && b && c);
  const restart = (taskId: string) =>
    f.send({ type: "send", taskId, commandId: randomUUID(), text: "再检查一下" });
  await restart(a.taskId);
  await restart(b.taskId);
  await assert.rejects(restart(c.taskId), /task_busy/);
  assert.equal((await children()).filter((child) => child.state === "queued").length, 4);
  await f.send({ type: "stop", taskId: "t", commandId: "stop-all" });
  assert.equal(UsageReport.parse(await f.send(usage)).unknownTurns, 1);
  for (const n of [1, 2]) {
    await f.send({ type: "send", taskId: "t", text: "继续检查", commandId: randomUUID() });
    await settled(t, f, 1 + n * 2);
    assert.equal((await children()).length, 6 + n);
    assert.equal((await children()).filter((c) => c.state === "completed").length, n);
  }
});

test("连续八轮通知后压缩不会释放名额，用户发新消息后再通知", async (t) => {
  const { f, approve, children } = await setup(t, { compact: true, turns: [[delegate]] });
  await f.create();
  await approve();
  await settled(t, f, 2);
  const [child] = await children();
  assert.ok(child);
  const follow = async () => {
    await f.send({ type: "send", taskId: child.taskId, commandId: randomUUID(), text: "补充" });
    await f.wait("completed", child.taskId);
  };
  for (let i = 2; i <= 8; i++) {
    await follow();
    await settled(t, f, i + 1);
  }
  await f.send({ type: "compact", taskId: "t", commandId: "compact" });
  await settled(t, f, 10);
  await follow();
  // Opening a second child turn lets the first delivery drain before checking its parent.
  await follow();
  assert.equal((await f.conversation()).turns.length, 10);
  await f.send({ type: "send", taskId: "t", commandId: "user", text: "我还有一个问题" });
  await settled(t, f, 11);
  await follow();
  await settled(t, f, 12);
  assert.equal((await f.conversation()).turns.filter((r) => r.helperNotice).length, 9);
});

test("启用重启后继续也不重派，帮手和旁边问共享主任务副本但不能代替它放回或进入同批", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[delegate, { op: "question" }]], readTurn: [{ op: "text", text: "旁问" }] },
    undefined,
    true,
  );
  await f.send({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "create",
    batchId: "b",
    copy: {},
    projectDir: f.projectDir,
    text: "选择方案",
  });
  await approve();
  const { task } = await f.wait("awaiting_answer");
  const [child] = await children();
  assert.ok(child);
  assert.equal(child.state, "queued");
  assert.equal(child.batchId, undefined);
  assert.equal(child.sideOf, undefined);
  assert.equal(child.workspace.kind, "copy");
  assert.equal(child.workDir, task.workDir);
  await assert.rejects(f.send({ type: "put_back_preview", taskId: child.taskId }), /not_a_copy/);
  await f.send({
    type: "ask_side",
    taskId: "t",
    newTaskId: "side",
    commandId: "side",
    text: "为什么",
  });
  const side = (await f.wait("completed", "side")).task;
  assert.equal(side.workDir, task.workDir);
  assert.equal(side.delegate, undefined);
  assert.equal(side.batchId, undefined);
  await f.reopen();
  assert.equal((await f.conversation()).task.state, "interrupted");
  assert.equal((await f.conversation(child.taskId)).task.state, "interrupted");
  await f.reopen();
  assert.equal((await children()).length, 1);
  assert.equal((await f.conversation()).turns.length, 1);
  assert.equal(trace(join(f.root, "other")).filter((l) => l === "prompt").length, 0);
});

test("以前的帮手已做完，不妨碍主任务后来独立的一轮在重启后继续", async (t) => {
  const { f, approve, children } = await setup(
    t,
    {
      turns: [
        [delegate],
        [],
        [{ op: "text", text: "新的工作" }, { op: "hang" }],
        [{ op: "text", text: "继续完成" }],
      ],
    },
    undefined,
    true,
  );
  await f.create();
  await approve();
  await settled(t, f, 2);
  await f.send({ type: "send", taskId: "t", commandId: "fresh", text: "后续独立工作" });
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation()).entries.some((e) => e.kind === "message" && e.text === "新的工作"),
      ),
    { timeout: 30000 },
  );
  await f.reopen();
  await settled(t, f, 4);
  assert.equal((await children()).length, 1);
  assert.equal(trace(f.agentDir).filter((l) => l === "mcp delegate ok").length, 1);
  assert.ok(
    (await f.conversation()).entries.some((e) => e.kind === "message" && e.text === "继续完成"),
  );
});

test("独立副本的帮手在忙，主任务不收好、不换目录，批量只移可动项，帮手不参与排序", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[{ ...delegate, args: { ...delegate.args, copy: true } }], []] },
    { turns: [[{ op: "text", text: "工作中" }, { op: "hang" }]] },
  );
  const projectDir = join(f.root, "另一目录");
  mkdirSync(projectDir);
  await f.trust(projectDir);
  await f.create();
  await approve();
  const { task } = await f.wait("completed");
  const [child] = await children();
  assert.ok(child?.delegate?.copy);
  await f.wait("running", child.taskId);
  await f.create("separate", projectDir);
  await f.wait("completed", "separate");
  await f.send({ type: "mark_read", commandId: "read", taskId: "t", unread: false });
  const now = Date.now.bind(Date);
  const clock = t.mock.method(Date, "now", () => now() + 2 * 86400000);
  const preview = await f.send({ type: "settlement_preview", days: 1 });
  clock.mock.restore();
  assert.ok(
    preview.type === "settlement_preview" && !preview.candidates.some((c) => c.taskId === "t"),
  );
  await assert.rejects(
    f.send({ type: "set_box", taskId: "t", box: "settled", commandId: "settle" }),
    /task_busy/,
  );
  await assert.rejects(
    f.send({
      type: "move_task",
      taskId: "t",
      turnId: task.turnId,
      projectDir,
      newTaskId: "new",
      commandId: "move",
    }),
    /task_busy/,
  );
  await assert.rejects(
    f.send({ type: "relocate", taskId: "t", projectDir, scope: "task", commandId: "relocate" }),
    /task_busy/,
  );
  await f.send({ type: "save_group", commandId: "group", groupId: "g", name: "新组" });
  const receipt = await f.send({
    type: "move_tasks",
    taskIds: [child.taskId, "t", "separate"],
    groupId: "g",
    commandId: "many",
  });
  assert.ok(receipt.type === "receipt");
  assert.deepEqual(receipt.results, [
    { taskId: child.taskId, error: "unsupported" },
    { taskId: "t", error: "task_busy" },
    { taskId: "separate" },
  ]);
  const stale = await f.send({
    type: "move_tasks",
    taskIds: ["separate"],
    groupId: null,
    anchor: { id: child.taskId, side: "before" },
    commandId: "anchor",
  });
  assert.ok(stale.type === "receipt" && stale.results?.[0]?.error === "stale_anchor");
  await f.send({ type: "move_tasks", taskIds: ["separate"], groupId: null, commandId: "back" });
  assert.equal((await f.conversation(child.taskId)).task.manualOrder, undefined);
  assert.equal((await f.conversation("separate")).task.manualOrder, 1);
  assert.equal((await f.conversation()).task.box, "active");
});

for (const phase of ["派工", "通知"])
  test(`重启后先精简再发与接着做同时开启，${phase}轮中断不重派、不唤醒、不发送`, async (t) => {
    const interrupted: Script["turns"][number] = [
      { op: "usage", used: 95, size: 100 },
      { op: "hang" },
    ];
    const notice = phase === "通知";
    const { f, approve, children } = await setup(
      t,
      { compact: true, turns: notice ? [[delegate], interrupted] : [[delegate, ...interrupted]] },
      undefined,
      true,
    );
    await f.create();
    await approve();
    await t.waitFor(
      async () => assert.equal((await f.conversation()).turns.at(-1)?.usage?.used, 95),
      { timeout: 15000 },
    );
    await f.send({
      type: "enqueue",
      taskId: "t",
      commandId: "en",
      queueId: "q",
      when: "next_turn",
      text: "不该发送",
    });
    await f.reopen();
    await f.reopen();
    const c = await f.conversation();
    assert.equal(c.task.state, "interrupted");
    assert.equal(c.turns.length, notice ? 2 : 1);
    assert.equal(c.turns.filter((row) => row.helperNotice).length, Number(notice));
    assert.ok(c.queue[0]?.paused);
    assert.equal((await children()).length, 1);
    assert.equal(trace(f.agentDir).filter((x) => x === "mcp delegate ok").length, 1);
    assert.ok(!trace(f.agentDir).some((x) => x.startsWith("compact ")));
    assert.equal(trace(join(f.root, "other")).filter((x) => x === "prompt").length, Number(notice));
  });

test("帮手补充与自动唤醒不触发候选或标题，独立小活不重复计入编程用量", async (t) => {
  const { f, approve, children } = await setup(
    t,
    {
      nativeSuggestions: true,
      turns: [[delegate], [], []],
      readTurn: [{ op: "usage" }, { op: "text", text: "提交说明" }],
    },
    {
      nativeSuggestions: true,
      turns: [
        [],
        [
          { op: "tokens", input: 40, output: 10, cached: 0 },
          { op: "text", text: "已做完" },
          { op: "suggestion", text: "再试一次" },
        ],
      ],
    },
  );
  const model = { mode: "model", agentId: "test", modelId: "default" } as const;
  await f.engine.updateSettings({ textModels: { title: model, suggestion: model, commit: model } });
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "create",
    title: "已有标题",
    text: "开始",
    projectDir: f.projectDir,
    agentId: "test",
  });
  await approve();
  await settled(t, f, 2);
  const [child] = await children();
  assert.ok(child);
  await f.send({
    type: "send",
    commandId: "more",
    taskId: child.taskId,
    text: "再确认",
    suggest: true,
  });
  await f.wait("completed", child.taskId);
  await settled(t, f, 3);
  for (const taskId of ["t", child.taskId]) {
    const { task } = await f.conversation(taskId);
    const result = await f.send({
      type: "suggest_prompt",
      taskId,
      turnId: task.turnId,
      revision: 1,
      empty: true,
    });
    assert.ok(result.type === "suggest_prompt" && !result.text);
  }
  assert.ok(!trace(join(f.root, "other")).includes("suggestions enabled"));
  assert.ok(!trace(f.agentDir).some((x) => x.startsWith("text-only")));
  const history = await f.send({ type: "prompt_history" });
  assert.ok(history.type === "prompt_history");
  assert.deepEqual(
    history.items.map((x) => x.text),
    ["再确认", "开始"],
  );
  const request = {
    type: "generate_text",
    purpose: "commit",
    requestId: "once",
    input: "提交",
  } as const;
  await f.send(request);
  await f.send(request);
  const report = UsageReport.parse(await f.send(usage));
  assert.equal(report.total.input, 40);
  assert.equal(report.smallJobs?.length, 1);
  assert.equal(report.smallJobs?.[0]?.calls, 1);
  assert.equal(report.smallJobs?.[0]?.purpose, "commit");
  assert.equal(trace(f.agentDir).filter((x) => x === "mcp attached").length, 3);
  await f.reopen();
  assert.deepEqual(UsageReport.parse(await f.send(usage)), report);
});

test("更换登录立即清除旧一次性引用、待填卡片和一直允许，排队帮手不沿用旧授权", async (t) => {
  const { f, approve, children } = await setup(t, {
    turns: [[delegate, { op: "text", text: "已派出" }, { op: "hang" }]],
  });
  await f.create();
  await approve("always");
  await t.waitFor(async () => assert.equal((await children())[0]?.state, "queued"), {
    timeout: 15000,
  });
  const { task } = await f.conversation();
  const scope = {
    taskId: "t",
    turnId: task.turnId,
    agentId: task.agentId,
    projectDir: task.projectDir,
    ...secret.args,
  };
  const vault = f.engine.secrets;
  assert.ok(vault instanceof Secrets);
  const held = vault.request(scope, new AbortController().signal, () => true);
  const card = (await f.conversation()).task.secret;
  assert.ok(card);
  await vault.handlers.submit({
    taskId: "t",
    turnId: task.turnId,
    requestId: card.requestId,
    value: randomUUID(),
  });
  const { ref } = await held;
  const rejected = assert.rejects(
    vault.request(scope, new AbortController().signal, () => true),
    /secret_expired/,
  );
  const pending = (await f.conversation()).task.secret;
  assert.ok(pending);
  assert.equal((await f.engine.delegates.handlers.grants({})).length, 1);
  const next = testingAgent(join(f.root, "changed"), { mcp: true, turns: [[]] });
  await f.engine.updateSettings({
    agents: new Map([
      ["test", next],
      ["other", testingAgent(join(f.root, "other"), { agentId: "other", turns: [[]] })],
    ]),
  });
  await rejected;
  await assert.rejects(
    f.engine.consumeSecret(scope, ref, async () => assert.fail()),
    /secret_expired/,
  );
  await assert.rejects(
    vault.handlers.submit({
      taskId: "t",
      turnId: task.turnId,
      requestId: pending.requestId,
      value: "unused",
    }),
    /secret_expired/,
  );
  assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
  await f.reopen();
  assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
  assert.ok(!trace(join(f.root, "other")).includes("prompt"));
});

test("整仓库 Git 独占期间帮手只能排队，帮手在写时 Git 也必须等", async (t) => {
  const { f, approve, children } = await setup(
    t,
    { turns: [[delegate], [], []] },
    { turns: [[], [{ op: "write", name: "helper.txt", text: "完成" }, { op: "hang" }]] },
  );
  // Only the native form expands the short names Windows gives its temp folder.
  const root = realpathSync.native(f.projectDir);
  const dir = join(root, "nested");
  mkdirSync(dir);
  await f.trust(dir);
  await f.create("t", dir);
  await approve();
  await settled(t, f, 2);
  const [child] = await children();
  assert.ok(child);
  const file = join(dir, "helper.txt");
  await f.engine.git.exclusive(root, async () => {
    await f.send({ type: "send", taskId: child.taskId, text: "写文件", commandId: "write" });
    assert.equal((await f.conversation(child.taskId)).task.state, "queued");
    assert.equal(existsSync(file), false);
  });
  await t.waitFor(() => assert.ok(existsSync(file)), { timeout: 15000 });
  assert.equal(readFileSync(file, "utf8"), "完成");
  await assert.rejects(
    f.engine.git.exclusive(root, async () => assert.fail()),
    /project_busy/,
  );
});

test("桌面账号包装保留帮手、原生上报和无工具小活，换接收方登录后重启旧授权作废", async (t) => {
  const temp = temporary(t);
  const dir = join(temp.root, "instance");
  const parent = testingLaunch(dir, {
    mcp: true,
    nativeSuggestions: true,
    turns: [[{ op: "native", childId: "worker", state: "completed" }, delegate], []],
    readTurn: [{ op: "text", text: "提交说明" }],
  });
  const other = testingLaunch(join(temp.root, "other"), {
    agentId: "other",
    mcp: true,
    turns: [[]],
  });
  const instance = (revision: string) => ({
    revision,
    custom: false,
    secrets: [],
    beforeStart() {},
    report() {},
    display: (options: ConfigOption[]) => options,
  });
  const agents = new Map([
    ["test", instanceFactory(parent, instance("a1"))],
    ["other", instanceFactory(other, instance("b1"))],
  ]);
  const f = await fixture(t, { turns: [] }, 3, temp, {
    agents,
    mcp,
    textModels: { commit: { mode: "model", agentId: "test", modelId: "default" } },
  });
  await f.trust();
  await f.create();
  const pending = (await f.wait("awaiting_approval")).entries.find((e) => e.kind === "approval");
  assert.ok(pending?.kind === "approval" && pending.approval.scope);
  await f.send({
    type: "approve",
    taskId: "t",
    commandId: "yes",
    requestId: pending.approval.requestId,
    optionId: "always",
  });
  await settled(t, f, 2);
  const { task } = await f.conversation();
  assert.ok(task.nativeHelpers?.[0]?.sessionId.startsWith("oc1:test:a1:"));
  const result = await f.send({
    type: "generate_text",
    requestId: "small",
    purpose: "commit",
    input: "示例",
  });
  assert.ok(result.type === "generate_text" && result.source === "model");
  assert.equal(trace(dir).filter((x) => x === "mcp attached").length, 2);
  assert.equal(trace(dir).filter((x) => x.startsWith("text-only")).length, 1);
  await f.reopen();
  assert.equal((await f.engine.delegates.handlers.grants({})).length, 1);
  await f.engine.close();
  agents.set("other", instanceFactory(other, instance("b2")));
  await f.reopen();
  assert.deepEqual(await f.engine.delegates.handlers.grants({}), []);
});

test("支持帮手的普通轮能等到迟到的原生建议，额外调用上限为零也不花小活额度", async (t) => {
  const { f } = await setup(t, {
    nativeSuggestions: true,
    turns: [
      [
        { op: "text", text: "完成" },
        { op: "suggestion", text: "再查一次", delayMs: 180 },
      ],
    ],
  });
  await f.engine.updateSettings({
    textModels: { suggestion: { mode: "model", agentId: "test", modelId: "default" } },
    textLimits: AppSettings.parse({ textLimits: { suggestion: 0 } }).textLimits,
  });
  await f.send({
    type: "create",
    commandId: "create",
    taskId: "t",
    text: "核对",
    agentId: "test",
    projectDir: f.projectDir,
    suggest: true,
  });
  const { task } = await f.wait("completed");
  const result = await f.send({
    type: "suggest_prompt",
    taskId: task.taskId,
    turnId: task.turnId,
    revision: 1,
    empty: true,
  });
  assert.ok(
    result.type === "suggest_prompt" && result.source === "native" && result.text === "再查一次",
  );
  assert.ok(trace(f.agentDir).includes("mcp attached"));
  assert.equal(UsageReport.parse(await f.send(usage)).smallJobs, undefined);
});
