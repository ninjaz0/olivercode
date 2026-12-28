import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Answer, Settings } from "@olivercode/contracts";
import { replayAgent, trace } from "@olivercode/testing-agent";
import { fixture, temporary } from "./fixture.ts";

type Peer = "codex" | "claude";
async function replay(t: TestContext, name: Peer, ignoreMode = false, idleTimeoutMs = 0) {
  const temp = temporary(t);
  const agent = replayAgent(join(temp.root, "agent"), name, ignoreMode);
  const f = await fixture(t, { turns: [] }, 1, temp, {
    agents: new Map([["test", agent]]),
    idleTimeoutMs,
  });
  await f.trust();
  const start = (text: string, settings?: Settings) =>
    f.send({
      type: "create",
      text,
      taskId: "t",
      commandId: "start",
      agentId: "test",
      projectDir: f.projectDir,
      permission: "edit",
      settings,
    });
  const next = (text: string) => f.send({ type: "send", taskId: "t", commandId: text, text });
  return { ...f, start, next };
}

for (const name of ["codex", "claude"] as const) {
  const codex = name === "codex";
  const required = codex ? "read-only" : "default";
  const effort = codex ? "reasoning_effort" : "effort";
  test(`${name} replay negotiates manual approval, previews an edit, restores, forks and undoes`, async (t) => {
    const f = await replay(t, name);
    const path = join(f.projectDir, "样例 文件.txt");
    writeFileSync(path, "原文");
    await f.start("edit", { [effort]: "high" });
    const result = await f.wait("completed");
    const agents = await f.send({ type: "agents" });
    assert.ok(agents.type === "agents");
    const status = agents.agents[0]?.status;
    assert.ok(status?.installed && status.capabilities.resume && status.capabilities.steer);
    assert.ok(
      status.capabilities.fork && status.capabilities.authStatus && status.capabilities.quota,
    );
    assert.equal(status.capabilities.autoReview, false);
    assert.equal(status.login, "authenticated");
    assert.deepEqual(
      status.loginMethods.map((m) => m.id),
      codex ? ["chat-gpt"] : [],
    );
    assert.equal(status.models[0]?.id, "sample");
    assert.equal(result.task.configOptions.find((o) => o.id === effort)?.currentValue, "high");
    assert.equal(
      result.task.configOptions.some((o) => o.id === "mode"),
      false,
    );
    const approval = result.entries.find((e) => e.kind === "approval")?.approval;
    assert.ok(approval?.automatic);
    assert.equal(approval.selected, codex ? "allow_once" : "allow-once");
    assert.deepEqual(
      approval.options.map((o) => o.kind),
      ["allow_once", "allow_always", "reject_once"],
    );
    assert.equal(
      approval.options[1]?.name,
      codex
        ? "Yes, and don't ask again for these files"
        : "Yes, allow all edits during this session",
    );
    assert.deepEqual(approval.paths, [join(result.task.workDir, "样例 文件.txt")]);
    assert.equal(approval.diffs[0]?.oldText, "原文");
    assert.equal(approval.diffs[0]?.newText, "新文");
    assert.equal(result.turns[0]?.steps?.[0]?.status, "completed");
    assert.equal(result.turns[0]?.usage?.used, 120);
    if (!codex) assert.equal(result.turns[0]?.usage?.cumulativeUsage?.inputTokens, 100);
    assert.ok(result.task.quota.kind === "known");
    assert.equal(result.task.quota.pools[0]?.meters[0]?.usedPercent, 18.5);
    assert.equal(readFileSync(path, "utf8"), "新文");
    assert.ok(result.entries.some((e) => e.kind === "cursor" && e.cursor.canFork));
    const identity = { taskId: "t", turnId: result.task.turnId };
    const diff = await f.send({ type: "diff", ...identity, path: "样例 文件.txt" });
    assert.ok(diff.type === "diff");
    assert.equal(diff.after, "新文");
    await f.reopen();
    await f.send({
      type: "fork",
      commandId: "fork",
      taskId: "t",
      newTaskId: "child",
      cursorId: "after:sample",
      text: "again",
    });
    assert.equal((await f.wait("completed", "child")).task.sessionId, "session-2");
    await f.next("again");
    const restored = await f.wait("completed");
    assert.equal(restored.task.sessionId, "session-1");
    assert.deepEqual(
      restored.entries.flatMap((e) =>
        e.kind === "message" && e.role === "assistant" ? [e.text] : [],
      ),
      ["已更新。", "继续。"],
    );
    const sent = trace(f.agentDir);
    for (const step of ["new", "resume", "fork"])
      assert.ok(sent.includes(`${step} mode=${required}`), sent.join("\n"));
    await f.send({ type: "undo", commandId: "undo", ...identity });
    assert.equal(readFileSync(path, "utf8"), "原文");
  });
  test(`${name} replay preserves the precise command denial and accepts the form response`, async (t) => {
    const f = await replay(t, name);
    await f.start("command");
    const pending = await f.wait("awaiting_approval");
    const approval = pending.entries.find((e) => e.kind === "approval")?.approval;
    assert.ok(approval);
    assert.equal(approval.command, "echo sample");
    assert.equal(approval.toolKind, "execute");
    assert.deepEqual(
      approval.options.map((o) => o.optionId),
      codex
        ? ["allow_once", "allow_for_session", "decline", "cancel"]
        : ["allow-once", "allow-with-updates", "reject"],
    );
    await f.send({
      type: "approve",
      taskId: "t",
      commandId: "deny",
      requestId: approval.requestId,
      optionId: codex ? "decline" : "reject",
    });
    assert.ok(
      (await f.wait("completed")).entries.some((e) => e.kind === "tool" && e.status === "failed"),
    );
    await f.next("question");
    const q = (await f.wait("awaiting_answer")).entries.find(
      (e) => e.kind === "question",
    )?.question;
    assert.ok(q?.toolCallId === "ask");
    const props = q.schema.properties;
    assert.ok(
      props &&
        typeof props === "object" &&
        Object.hasOwn(props, codex ? "style" : "question_0_custom"),
    );
    const answer: Answer = codex
      ? { style: "简洁" }
      : { question_0: ["简洁"], question_0_custom: "加上标题" };
    await f.send({
      type: "answer",
      taskId: "t",
      requestId: q.requestId,
      commandId: "reply",
      answer,
    });
    assert.deepEqual(
      (await f.wait("completed")).entries.find((e) => e.kind === "question")?.question.answer,
      answer,
    );
    assert.ok(trace(f.agentDir).some((l) => l.includes('"action":"accept"')));
  });
  test(`${name} replay reports reset, waits for explicit resume and distinguishes missing login`, async (t) => {
    const f = await replay(t, name);
    await f.start("limit");
    const exhausted = await f.wait("quota_exhausted");
    assert.equal(exhausted.task.resetsAt, "2031-02-03T04:05:06.000Z");
    assert.ok(exhausted.task.quota.kind === "known");
    assert.equal(exhausted.task.quota.pools[0]?.state, "exhausted");
    assert.equal(exhausted.task.quota.pools[0]?.meters[0]?.status, "exceeded");
    await f.reopen();
    assert.equal((await f.conversation()).task.state, "quota_exhausted");
    await f.send({ type: "continue", taskId: "t", commandId: "continue", text: "login" });
    assert.equal((await f.wait("login_required")).task.sessionId, exhausted.task.sessionId);
    assert.deepEqual(
      trace(f.agentDir).filter((l) => l.startsWith("prompt ")),
      ["prompt limit", "prompt login"],
    );
    const agents = await f.send({ type: "agents" });
    assert.ok(agents.type === "agents");
    assert.equal(agents.agents[0]?.status.login, "unauthenticated");
    await f.send({ type: "logout", commandId: "logout", agentId: "test" });
    const current = await f.send({ type: "agents" });
    assert.ok(current.type === "agents");
    assert.equal(current.agents[0]?.status.login, "authenticated");
  });
  test(`${name} never prompts after ignored setup or an attempted native mode override`, async (t) => {
    const f = await replay(t, name, true);
    await f.start("edit");
    assert.equal((await f.wait("failed")).task.reason, "unsupported_config");
    assert.ok(!trace(f.agentDir).some((l) => l.startsWith("prompt ")));
    const g = await replay(t, name);
    await g.start("edit", { mode: codex ? "agent" : "auto" });
    assert.equal((await g.wait("failed")).task.reason, "unsupported_config");
    assert.deepEqual(trace(g.agentDir), []);
  });
  test(`${name} replay keeps transport, length and stop outcomes separate`, async (t) => {
    const f = await replay(t, name);
    await f.start("network");
    // Claude's ordinary v1 error does not expose AIR's transport_lost label.
    assert.equal((await f.wait("failed")).task.reason, codex ? "transport_lost" : "agent_failed");
    await f.next("burst-limit");
    assert.equal((await f.wait("failed")).task.reason, "rate_limited");
    await f.next("cancelled");
    assert.equal((await f.wait("stopped")).task.reason, "cancelled");
    if (codex) {
      await f.next("cancel-rpc");
      assert.equal((await f.wait("stopped")).task.reason, "cancelled");
      await f.next("no-reset");
      assert.equal((await f.wait("quota_exhausted")).task.resetsAt, undefined);
    } else {
      await f.next("refusal");
      assert.equal((await f.wait("failed")).task.reason, "refusal");
    }
    // Separate task: the message after a full context carries a handoff, which
    // the replay cannot match to one of its recorded prompts.
    const g = await replay(t, name);
    await g.start("context");
    assert.equal((await g.wait("failed")).task.reason, codex ? "context_exhausted" : "max_tokens");
  });
}
test("a reused session cannot send another prompt after a native permission change", async (t) => {
  const f = await replay(t, "claude", false, 60_000);
  await f.start("changed-mode");
  await f.wait("completed");
  await f.next("again");
  assert.equal((await f.wait("failed")).task.reason, "unsupported_config");
  assert.deepEqual(
    trace(f.agentDir).filter((l) => l.startsWith("prompt ")),
    ["prompt changed-mode"],
  );
});

test("a delete within edit, a move, a missing hunk and a missing preview all require a user decision", async (t) => {
  const f = await replay(t, "codex");
  for (const scenario of ["delete", "move", "partial", "missing"]) {
    if (scenario === "delete") await f.start(scenario);
    else await f.next(scenario);
    const pending = await f.wait("awaiting_approval");
    const a = pending.entries.find((e) => e.kind === "approval" && e.approval.status === "pending");
    assert.ok(a?.kind === "approval");
    if (scenario === "delete") assert.equal(a.approval.toolKind, "delete");
    else assert.ok(a.approval.detailsMissing);
    await f.send({
      type: "approve",
      taskId: "t",
      commandId: `deny-${scenario}`,
      requestId: a.approval.requestId,
      optionId: "cancel",
    });
    await f.wait("completed");
  }
  await f.next("secret");
  assert.ok(!(await f.wait("completed")).entries.some((e) => e.kind === "question"));
  assert.ok(trace(f.agentDir).includes('answer {"action":"decline"}'));
});
test("an additional blocked path on a Claude edit prevents automatic permission", async (t) => {
  const f = await replay(t, "claude");
  await f.start("outside");
  const a = (await f.wait("awaiting_approval")).entries.find(
    (e) => e.kind === "approval",
  )?.approval;
  assert.ok(a);
  assert.ok(a.paths.includes("../其他文件.txt"));
  await f.send({
    type: "approve",
    taskId: "t",
    commandId: "deny",
    requestId: a.requestId,
    optionId: "reject",
  });
  await f.wait("completed");
});

test("Claude side sessions decline implementation and convert the proposal to just an answer", async (t) => {
  const f = await replay(t, "claude");
  await f.start("again");
  const before = await f.wait("completed");
  await f.send({
    type: "ask_side",
    commandId: "ask",
    taskId: "t",
    newTaskId: "side",
    text: "能解释一下吗？",
  });
  const side = await f.wait("completed", "side");
  assert.equal(side.task.planReady, undefined);
  assert.equal(
    side.entries.some((e) => e.kind === "plan" || e.kind === "approval"),
    false,
  );
  assert.deepEqual(
    side.entries.flatMap((e) => (e.kind === "message" && e.role === "assistant" ? [e.text] : [])),
    ["先检查文档，再修改标题。"],
  );
  assert.deepEqual(await f.conversation(), before);
  assert.ok(trace(f.agentDir).some((line) => line.startsWith("new mode=plan")));
});
