import assert from "node:assert/strict";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Snapshots } from "@olivercode/snapshots";
import { testingAgent, trace } from "@olivercode/testing-agent";
import { fixture, gitPath } from "./fixture.ts";

test("zero days retains even an old unreferenced backup on restart and cleanup, until retention is changed", async (t) => {
  const f = await fixture(t, { turns: [] }, 3, undefined, { snapshotRetentionDays: 0 });
  await f.trust();
  const store = await Snapshots.open({
    root: f.projectDir,
    dataDir: join(f.root, "data", "snapshots"),
    gitPath,
  });
  writeFileSync(join(f.projectDir, "archive"), "kept");
  const { id } = await store.take();
  const file = join(store.directory, `${id}.json`);
  const old = new Date(Date.now() - 90 * 86400000);
  utimesSync(file, old, old);
  await f.reopen();
  assert.equal((await store.get(id)).files.length, 1);
  const cleanup = async (commandId: string) => {
    const receipt = await f.send({ type: "cleanup", commandId });
    assert.ok(receipt.type === "receipt" && receipt.status === "done");
  };
  await cleanup("keep");
  assert.ok(existsSync(file));
  await f.engine.updateSettings({ keepBackupsDays: 7 });
  await f.engine.updateSettings({ keepBackupsDays: 0 });
  await cleanup("keep-again");
  assert.ok(existsSync(file));
  await f.engine.updateSettings({ keepBackupsDays: 30 });
  await cleanup("expire");
  assert.ok(!existsSync(file));
});

test("a file limit change uses one limit across a running turn and the new limit from the next capture", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [
        [{ op: "permission" }, { op: "write", name: "large", text: "first" }],
        [{ op: "write", name: "large", text: "second" }],
        [],
      ],
    },
    3,
    undefined,
    { maxFileBytes: 2 },
  );
  await f.trust();
  await f.create();
  const pending = await f.wait("awaiting_approval");
  const approval = pending.entries.find((e) => e.kind === "approval")?.approval;
  assert.ok(approval);
  await f.engine.updateSettings({ maxFileMegabytes: 16 });
  await f.send({
    type: "approve",
    commandId: "permit",
    taskId: "t",
    requestId: approval.requestId,
    optionId: "allow:1",
  });
  const first = await f.wait("completed");
  assert.ok(first.turns[0]?.skipped.some((s) => s.path === "large" && s.reason === "too_large"));
  await f.send({ type: "send", taskId: "t", text: "下一次", commandId: "next" });
  const second = await f.wait("completed");
  assert.deepEqual(second.turns.at(-1)?.skipped, []);
  const delta = await f.send({ type: "changes", taskId: "t", turnId: second.task.turnId });
  assert.ok(delta.type === "changes" && delta.changes[0]?.kind === "modified");
  await f.engine.updateSettings({ maxFileBytes: 1 });
  await f.send({ type: "send", taskId: "t", text: "第三次", commandId: "third" });
  const third = await f.wait("completed");
  assert.ok(
    third.turns.at(-1)?.skipped.some((s) => s.path === "large" && s.reason === "too_large"),
  );
});

test("replacing the agent registry retires idle connections and prevents removed adapters from starting", async (t) => {
  const f = await fixture(t, { turns: [[]] }, 3, undefined, { idleTimeoutMs: 60000 });
  await f.trust();
  await f.create();
  await f.wait("completed");
  await assert.rejects(
    f.engine.updateSettings({ agents: new Map(), maxFileBytes: -1 }),
    /invalid_engine_options/,
  );
  const original = await f.send({ type: "agents" });
  assert.ok(original.type === "agents" && original.agents[0]?.status.installed);
  await f.engine.updateSettings({
    agents: new Map([["test", testingAgent(f.agentDir, { turns: [[], [{ op: "echo" }]] })]]),
  });
  const updated = await f.send({ type: "agents" });
  assert.ok(updated.type === "agents" && updated.agents[0]?.status.installed === null);
  await f.send({ type: "send", taskId: "t", commandId: "next", text: "新配置" });
  const done = await f.wait("completed");
  assert.ok(
    done.entries.some((e) => e.kind === "message" && e.role === "assistant" && e.text === "新配置"),
  );
  assert.equal(trace(f.agentDir).filter((l) => l.startsWith("start ")).length, 2);
  const extra = join(f.root, "extra");
  const other = testingAgent(extra, { agentId: "other", turns: [[]] });
  other.label = "我的 AI";
  const factories = new Map([["other", other]]);
  const removed: string[] = [];
  f.engine.subscribe((e) => {
    if (e.type === "agent_removed") removed.push(e.agentId);
  });
  await f.engine.updateSettings({ agents: factories });
  factories.clear();
  assert.deepEqual(removed, ["test"]);
  const available = await f.send({ type: "agents" });
  assert.ok(available.type === "agents");
  assert.equal(available.agents[0]?.status.name, "我的 AI");
  assert.deepEqual(
    available.agents.map((a) => a.status.agentId),
    ["other"],
  );
  await assert.rejects(f.create("removed"), /unknown_agent/);
  await f.send({
    type: "create",
    agentId: "other",
    projectDir: f.projectDir,
    taskId: "new",
    text: "开始",
    commandId: "new",
  });
  await f.wait("completed", "new");
  assert.equal(trace(extra).filter((l) => l === "prompt").length, 1);
});

test("removing an active agent keeps the current turn usable without retaining a stale connection or status", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "permission" }, { op: "quota" }]] }, 3, undefined, {
    idleTimeoutMs: 60000,
  });
  await f.trust();
  await f.create();
  const { entries } = await f.wait("awaiting_approval");
  const approval = entries.find((e) => e.kind === "approval")?.approval;
  assert.ok(approval);
  await f.engine.updateSettings({ agents: new Map() });
  await f.send({
    type: "approve",
    taskId: "t",
    requestId: approval.requestId,
    optionId: "allow:1",
    commandId: "yes",
  });
  await f.wait("completed");
  const active = await f.send({ type: "agents" });
  assert.ok(active.type === "agents" && !active.agents.length);
  await assert.rejects(
    f.send({ type: "send", taskId: "t", text: "继续", commandId: "deny" }),
    /unknown_agent/,
  );
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
});
