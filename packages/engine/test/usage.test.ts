import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acpFactory } from "@olivercode/agents";
import { Task, Turn, UsageReport } from "@olivercode/contracts";
import { Ledger } from "../src/ledger.ts";
import { sqlite, type TurnRecord } from "../src/store.ts";
import { observeUsage } from "../src/usage.ts";
import { fixture, temporary } from "./fixture.ts";

const all = { type: "usage", from: 0, to: 8_640_000_000_000_000, bucket: "day" } as const;
const model = "claude-opus-5-6";
const claude = { agentId: "claude", modelId: model, configOptions: [] };
function record(id: string, at = 1, resume = false): TurnRecord {
  return {
    turn: Turn.parse({
      taskId: "t",
      turnId: id,
      sessionId: "s",
      startedAt: at,
      state: "completed",
      undone: false,
      skipped: [],
    }),
    plan: { commandId: id, text: "private", sessionId: resume ? "s" : undefined },
  };
}
function usage(n: number) {
  const counters = {
    inputTokens: 100 * n,
    outputTokens: 10 * n,
    cachedReadTokens: 60 * n,
    cachedWriteTokens: 20 * n,
    totalTokens: 110 * n,
  };
  return {
    used: 8000,
    size: 200000,
    cumulativeUsage: { ...counters, models: [{ model, usage: counters }] },
  };
}

test("按 AI 合并模型别名和筛选，用四项自定义单价重算，原始统计保持不变", (t) => {
  const { root, cleanup } = temporary(t);
  const db = sqlite(join(root, "db"), () => {});
  cleanup.defer(() => db.close());
  for (const id of ["alias", model]) {
    const row = record(id);
    const event = usage(1);
    const first = event.cumulativeUsage.models[0];
    assert.ok(first);
    first.model = id;
    observeUsage(row, event);
    db.transaction(() => db.usage.finish({ ...claude, modelId: id }, row, "completed"));
  }
  const result = db.usage.report(
    { ...all, filter: { models: [{ agentId: "claude", modelId: model }] } },
    undefined,
    [{ agentId: "claude", model, aliases: ["alias"], rates: [2, 3, 4, 5] }],
  );
  assert.equal(result.models.length, 1);
  assert.equal(result.total.input, 200);
  assert.equal(result.total.cost, (2 * (20 * 2 + 10 * 3 + 60 * 4 + 20 * 5)) / 1e6);
  assert.equal(db.usage.report(all).models.length, 2);
});

test("ACP 逐次和结束回包只记一次，恢复不重放，压缩、停止和失败保持原来的对话行为", async (t) => {
  const temp = temporary(t);
  const peer = acpFactory({
    id: "codex",
    command: process.execPath,
    args: [fileURLToPath(new URL("./usage-peer.ts", import.meta.url))],
    env: { HOME: temp.root, USERPROFILE: temp.root, ELECTRON_RUN_AS_NODE: "1" },
  });
  const f = await fixture(t, { turns: [] }, 1, temp, { agents: new Map([["codex", peer]]) });
  const report = async () => UsageReport.parse(await f.send(all));
  assert.equal((await report()).since, undefined);
  await f.trust();
  const taskId = "t";
  await f.send({
    type: "create",
    taskId,
    commandId: "create",
    text: "start",
    agentId: "codex",
    projectDir: f.projectDir,
  });
  const first = await f.wait("completed");
  assert.deepEqual(first.turns[0]?.usage, { used: 222, size: 200000 });
  assert.equal(first.entries.filter((e) => e.kind === "usage").length, 1);
  const start = await report();
  assert.equal(start.models[0]?.modelId, "gpt-6.3-astra");
  assert.deepEqual(start.total, {
    input: 200,
    output: 20,
    cached: 120,
    cost: (2 * (70 * 8 + 120 * 0.4 + 10 * 10 + 20 * 40)) / 1e6,
  });
  assert.equal(start.cacheSaved, (2 * 120 * 7.6) / 1e6);
  await f.reopen();
  await f.send({ type: "compact", taskId, commandId: "compact" });
  await f.wait("completed");
  assert.equal((await report()).unknownTurns, 1);
  const next = (text: string) => f.send({ type: "send", commandId: text, text, taskId });
  await next("result");
  await f.wait("completed");
  await next("fail");
  await f.wait("failed");
  await next("stop");
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation()).entries.some((e) => e.kind === "message" && e.text === "ready"),
      ),
    { timeout: 20_000 },
  );
  await f.send({ type: "stop", taskId, commandId: "cancel" });
  const stopped = await f.wait("stopped");
  assert.ok(!stopped.entries.some((e) => e.kind === "message" && e.text === "late"));
  const last = await report();
  assert.equal(last.total.input, 700);
  assert.equal(last.total.output, 70);
  assert.equal(last.total.cached, 420);
  assert.equal(last.completedTasks, 1);
  assert.equal(last.unknownTurns, 1);
  assert.equal(stopped.turns.at(-1)?.usage, undefined);
  await f.reopen();
  await next("after-stop");
  await f.wait("completed");
  const resumed = await report();
  assert.equal(resumed.total.input, 800);
  assert.equal(resumed.unknownTurns, 1);
  await f.send({ type: "delete", taskId, commandId: "delete" });
  await assert.rejects(f.conversation());
  await f.reopen();
  assert.deepEqual(await report(), resumed);
});

test("逐轮扣除累计数，跨进程恢复、重置、断档、分叉和更换 AI 不能重复算", (t) => {
  const { root, cleanup } = temporary(t);
  const path = join(root, "db");
  let db = sqlite(path, () => {});
  cleanup.defer(() => db.close());
  function put(id: string, n: number, resume = true, agent = claude, fork = false) {
    const row = record(id, Number(id), resume);
    if (fork) row.plan.cursor = { cursorId: "branch", canFork: true };
    observeUsage(row, usage(n));
    observeUsage(row, usage(n));
    observeUsage(row, { used: 1, size: 200000 });
    db.transaction(() => db.usage.finish(agent, row, "completed"));
  }
  put("1", 2, false);
  db.close();
  db = sqlite(path, () => {});
  put("2", 5);
  put("3", 1);
  put("4", 1);
  assert.equal(db.usage.report(all).total.input, 600);
  db.transaction(() => db.usage.finish(claude, record("5", 5, true), "stopped"));
  put("6", 9);
  put("7", 11);
  put("8", 40, true, claude, true);
  put("9", 41, true, { ...claude, agentId: "codex" });
  assert.equal(db.usage.report(all).unknownTurns, 4);
  assert.equal(db.usage.report(all).total.input, 800);
  assert.equal(db.usage.report({ ...all, from: 2, to: 3 }).total.input, 300);
  assert.equal(db.usage.report({ ...all, from: 7, to: 8 }).total.input, 200);
  assert.equal(db.usage.report({ ...all, from: 10 }).since, 1);
  assert.equal(db.usage.report({ ...all, from: 10 }).models.length, 0);
});

test("旧库原地升级，用旧命令、分隔线、上下文记录和剩下的事件补数，删除后只留统计", (t) => {
  const { root, cleanup } = temporary(t);
  const path = join(root, "db");
  sqlite(path, () => {}).close();
  const old = new DatabaseSync(path);
  old.exec(
    "DROP TABLE usage_hours; DROP TABLE usage_parts; DROP TABLE usage_turns; PRAGMA user_version=5;",
  );
  const save = old.prepare("INSERT INTO records(bucket,id,body,owner) VALUES(?,?,?,?)");
  save.run(
    "tasks",
    "t",
    JSON.stringify({ agentId: "codex", taskId: "t", title: "private", projectDir: root }),
    null,
  );
  save.run(
    "commands",
    "1",
    JSON.stringify({
      command: { commandId: "1", type: "create", agentId: "claude", text: "private" },
      receipt: { taskId: "t" },
    }),
    "t",
  );
  const entry = { taskId: "t", turnId: "1", kind: "usage", usage: usage(3) };
  old.prepare("INSERT INTO events(body) VALUES(?)").run(JSON.stringify({ type: "entry", entry }));
  const event = old.prepare("INSERT INTO events(body) VALUES(?)");
  event.run(
    JSON.stringify({
      type: "task",
      task: {
        turnId: "1",
        state: "running",
        agentId: "claude",
        configOptions: [{ type: "boolean", id: "fast", name: "Fast", currentValue: true }],
      },
    }),
  );
  event.run(
    JSON.stringify({ type: "task", task: { turnId: "1", state: "completed", agentId: "codex" } }),
  );
  for (const id of ["1", "2", "3", "4", "5"]) {
    const row = record(id, Number(id), id === "2");
    if (id === "1") row.turn.usage = { used: 10, size: 100 };
    if (id === "3") row.turn.usage = { used: 120, size: 200000 };
    if (id === "4")
      row.turn.usage = {
        used: 12,
        size: 50,
        cumulativeUsage: { inputTokens: 10, cachedReadTokens: 4, outputTokens: 2, totalTokens: 12 },
      };
    if (id === "5") delete row.plan.commandId;
    save.run("turns", id, JSON.stringify(row), "t");
  }
  save.run("entries", "usage", JSON.stringify({ ...entry, turnId: "2", usage: usage(5) }), "t");
  save.run(
    "entries",
    "change",
    JSON.stringify({
      taskId: "t",
      turnId: "2",
      kind: "divider",
      divider: "agent_changed",
      agentId: "codex",
      modelId: "gpt-5.4",
    }),
    "t",
  );
  old.close();
  const db = sqlite(path, () => {});
  const report = db.usage.report(all);
  assert.equal(report.total.input, 510);
  assert.equal(
    db.usage.report({ ...all, to: 2 }).total.cost,
    (6 * (20 * 4 + 60 * 0.2 + 20 * 5 + 10 * 20)) / 1e6,
  );
  assert.equal(report.unknownTurns, 1);
  assert.deepEqual(
    report.models.map((m) => [m.agentId, m.modelId, m.amount.input]),
    [
      ["claude", model, 500],
      ["codex", "gpt-5.4", 10],
    ],
  );
  db.transaction(() => db.deleteTask("t"));
  db.close();
  const reopened = sqlite(path, () => {});
  cleanup.defer(() => reopened.close());
  assert.deepEqual(reopened.usage.report(all), report);
  const raw = new DatabaseSync(path, { readOnly: true });
  cleanup.defer(() => raw.close());
  assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 8);
  const items = raw.prepare("SELECT * FROM usage_turns").all();
  assert.equal(items.length, 4);
  assert.ok(!JSON.stringify(items).includes("private"));
  assert.ok(!JSON.stringify(items).includes(root));
});

test("旁边问意外退出后结算，两个型号和缓存写入分别计价，旧消息不进入对话", (t) => {
  const { root, cleanup } = temporary(t);
  const path = join(root, "db");
  const db = sqlite(path, () => {});
  const ledger = new Ledger(db);
  const row = record("side");
  row.turn.state = "running";
  const task = Task.parse({
    ...row.turn,
    ...claude,
    projectDir: root,
    workDir: root,
    createdAt: 1,
    updatedAt: 1,
    quota: { kind: "unknown" },
    sideOf: "main",
    configOptions: [{ type: "boolean", id: "fast", name: "Fast", currentValue: true }],
  });
  db.transaction(() => {
    ledger.saveTask(task);
    ledger.saveTurn(row);
    ledger.receipt({ type: "send", commandId: "side", taskId: "t", text: "private" }, "accepted");
  });
  const start = db.eventRange();
  for (const id of [model, "claude-opus-5-5"])
    ledger.agentEvent("t", "side", {
      type: "tokens",
      source: "call",
      model: id,
      usage: usage(1).cumulativeUsage,
    });
  assert.deepEqual(db.eventRange(), start);
  db.close();
  const reopened = sqlite(path, () => {});
  cleanup.defer(() => reopened.close());
  const recovered = new Ledger(reopened);
  recovered.interrupt();
  recovered.interrupt();
  assert.equal(reopened.get("turns", "side")?.turn.state, "interrupted");
  assert.equal(reopened.get("turns", "side")?.measurements, undefined);
  assert.deepEqual(reopened.all("entries"), []);
  const r = reopened.usage.report(all);
  assert.equal(r.models.length, 2);
  assert.equal(r.total.input, 200);
  assert.equal(r.total.cost, (4 * (20 * 4 + 60 * 0.2 + 20 * 5 + 10 * 20)) / 1e6);
  assert.equal(r.completedTasks, 0);
  assert.equal(r.unknownTurns, 0);
});

test("结束的型号分项覆盖压缩和子调用，不把会话累计或普通输入重复计入", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const ledger = new Ledger(db);
  const row = record("a", 1, true);
  row.turn.state = "running";
  const task = Task.parse({
    ...row.turn,
    ...claude,
    projectDir: "D:\\tmp",
    workDir: "D:\\tmp",
    createdAt: 1,
    updatedAt: 1,
    quota: { kind: "unknown" },
  });
  db.transaction(() => {
    ledger.saveTask(task);
    ledger.saveTurn(row);
  });
  ledger.agentEvent("t", "a", { type: "usage", usage: usage(50) });
  ledger.agentEvent("t", "a", {
    type: "tokens",
    source: "call",
    model,
    usage: usage(1).cumulativeUsage,
  });
  const count = {
    inputTokens: 20,
    cachedInputTokens: 60,
    cachedWriteTokens: 20,
    outputTokens: 10,
    totalTokens: 110,
  };
  const quota = {
    token_count: count,
    model_usage: [
      { model, token_count: count },
      { model: "new-model", token_count: count },
    ],
  };
  for (let i = 0; i < 2; i++)
    ledger.agentEvent("t", "a", { type: "tokens", source: "prompt", quota });
  db.transaction(() => db.usage.finish(task, ledger.turn("t", "a"), "completed"));
  const r = db.usage.report(all);
  assert.equal(r.total.input, 200);
  assert.equal(r.total.cached, 120);
  assert.equal(r.total.output, 20);
  assert.equal(r.total.cost, (20 * 4 + 60 * 0.2 + 20 * 5 + 10 * 20) / 1e6);
  assert.equal(r.unpriced, true);
  assert.equal(r.cacheSaved, undefined);
  assert.equal(r.models.find((m) => m.modelId === "new-model")?.amount.cost, undefined);
});

test("缺失、无效、部分上报、明确的零各自保留，重放和事务回滚不增计", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const save = (id: number, cumulativeUsage: Record<string, number>) => {
    const row = record(String(id), id);
    observeUsage(row, { used: 6, size: 100, cumulativeUsage });
    db.usage.finish(claude, row, "completed");
  };
  assert.throws(() =>
    db.transaction(() => {
      save(1, { totalTokens: 100 });
      throw new Error("rollback");
    }),
  );
  assert.equal(db.usage.report(all).since, undefined);
  db.transaction(() => {
    save(1, { totalTokens: 20 });
    save(1, { totalTokens: 20 });
    save(2, { inputTokens: 10, outputTokens: 2, totalTokens: 12 });
    save(3, { inputTokens: 0, cachedReadTokens: 0, outputTokens: 0, totalTokens: 0 });
    save(4, { inputTokens: 1, cachedReadTokens: 8, outputTokens: 3, totalTokens: 4 });
    save(5, { totalTokens: -1 });
    save(6, { inputTokens: 4, outputTokens: 2, totalTokens: 5 });
    save(7, { totalTokens: 1.2 });
  });
  const r = UsageReport.parse(db.usage.report(all));
  assert.equal(r.total.totalTokens, 32);
  assert.equal(r.total.incomplete, true);
  assert.equal(r.unknownTurns, 4);
  assert.equal(r.completedTasks, 1);
  assert.equal(r.unpriced, true);
  assert.equal(db.usage.report({ ...all, from: 1, to: 3 }).total.cost, undefined);
  assert.equal(db.usage.report({ ...all, from: 3, to: 4 }).total.cost, 0);
  assert.equal(db.usage.report({ ...all, from: 4 }).models.length, 0);
});

test("以开始时间为准，按本机日历分组，夏令时跳过和重复的小时不挤到相邻日期", (t) => {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  const db = sqlite(":memory:", () => {});
  t.after(() => {
    db.close();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  db.transaction(() => {
    for (const [month, day, hours] of [
      [2, 8, 23],
      [10, 1, 25],
    ] as const) {
      const from = +new Date(2026, month, day);
      const to = +new Date(2026, month, day + 1);
      for (let at = from; at <= to; at += 3600000) {
        const row = record(String(at), at);
        row.turn.endedAt = to + 10;
        row.turn.usage = usage(1);
        db.usage.finish(claude, row, "completed");
      }
      const r = db.usage.report({ ...all, from, to });
      assert.equal(r.buckets.length, 1);
      assert.equal(r.total.input, 100 * hours);
      const hourly = db.usage.report({ ...all, from, to, bucket: "hour" });
      assert.deepEqual(
        hourly.buckets.map((b) => b.at),
        Array.from({ length: hours }, (_, i) => from + i * 3600000),
      );
    }
  });
});

test("恢复后的同型号子调用不会被主模型小计盖掉，逐次明细不全时用更完整的结束回包", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const child = record("child", 1, true);
  const full = { model, input: 100, cached: 60, written: 20, output: 10, total: 110 };
  child.measurements = { calls: [{ ...full }, { ...full }], result: [full] };
  const partial = record("partial", 2);
  partial.measurements = { calls: [{ total: 110, model }], result: [full] };
  const split = record("split", 3);
  split.measurements = {
    calls: [
      { ...full, inferred: true },
      { ...full, inferred: true },
    ],
    result: [full, { ...full, model: "claude-opus-5-5" }],
  };
  db.transaction(() => {
    for (const turn of [child, partial, split]) db.usage.finish(claude, turn, "completed");
  });
  const report = db.usage.report(all);
  assert.equal(report.total.input, 500);
  assert.equal(report.total.output, 50);
  assert.equal(report.total.cached, 300);
  assert.equal(report.unpriced, false);
  assert.equal(report.models.find((m) => m.modelId === "claude-opus-5-5")?.amount.input, 100);
});

test("目标逐轮累加，重复的轮次只记一次，无法识别的模型不套用选中的模型价格", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  db.transaction(() => {
    for (const i of [1, 2, 3, 3]) {
      const row = record(String(i), i);
      row.turn.goalRound = i;
      const update = usage(1);
      const first = update.cumulativeUsage.models[0];
      assert.ok(first);
      if (i === 2) first.model = "D:/private/folder";
      if (i === 3) first.model = "claude-opus-5-6-preview";
      observeUsage(row, update);
      db.usage.finish(claude, row, "completed");
    }
  });
  const r = db.usage.report(all);
  assert.equal(r.completedTasks, 1);
  assert.equal(r.total.input, 300);
  assert.equal(r.total.cost, (20 * 4 + 60 * 0.2 + 20 * 5 + 10 * 20) / 1e6);
  assert.equal(r.unpriced, true);
  assert.equal(r.estimated, true);
  assert.ok(!JSON.stringify(r).includes("private"));
});

test("整小时汇总和逐轮查询一致，缺计数、部分明细、写入费和完成任务都保留", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const from = +new Date("2026-09-20T00:00:00Z");
  const to = from + 3600000;
  db.transaction(() => {
    for (let i = 1; i <= 240; i++) {
      const row = record(String(i), from + i * 10000);
      row.turn.taskId = String(i % 24);
      const counter = {
        inputTokens: 100,
        outputTokens: 10,
        cachedReadTokens: 60,
        totalTokens: 110,
      };
      const data = [
        undefined,
        { totalTokens: 110 },
        counter,
        { ...counter, cachedWriteTokens: 0 },
        { ...counter, cachedWriteTokens: 30 },
        { ...counter, cachedWriteTokens: 5 },
      ][i % 6];
      if (data) observeUsage(row, { used: 1, size: 1000, cumulativeUsage: data });
      const task = i % 7 ? claude : { agentId: "codex", modelId: "gpt-5.4", configOptions: [] };
      db.usage.finish(task, row, "completed");
      db.usage.finish(task, row, "completed");
    }
  });
  const q = { ...all, bucket: "hour", from, to } as const;
  const fast = db.usage.report(q);
  const exact = db.usage.report({ ...q, from: from + 1, to: to - 1 });
  assert.deepEqual(fast, exact);
  assert.equal(fast.completedTasks, 24);
  assert.equal(fast.total.totalTokens, 200 * 110);
  assert.equal(fast.unknownTurns, 40);
  assert.ok(fast.unpriced && fast.total.cost);
  const slice = db.usage.report({ ...q, from: from + 10000, to: from + 70000 });
  assert.equal(slice.completedTasks, 6);
  assert.equal(slice.total.totalTokens, 550);
  assert.equal(slice.unknownTurns, 1);
});
