/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { canCompact, statusOf, taskFailure } from "../app/status.ts";
import { MockEngine } from "./engine.ts";

async function sample(scene: string, failure: string, noCompact = false) {
  const engine = new MockEngine(scene, false, true, { failure, noCompact });
  const reply = await engine.request({ type: "conversation", taskId: "form" });
  assert.equal(reply.type, "conversation");
  return reply.task;
}

test("任务、侧栏和指挥台使用同一失败原因，未知原因不透出原文", async () => {
  for (const [reason, text, action] of [
    ["transport_lost", "网断了", "continue"],
    ["context_exhausted", "这个对话太长了", "context"],
    ["rate_limited", "用得太快了", "continue"],
    ["overloaded", "对方服务太忙", "continueOrSwitch"],
    ["billing_error", "账号付费有问题", "switch"],
    ["policy_denied", "它不肯做这件事", "rephrase"],
    ["refusal", "它不肯做这件事", "rephrase"],
    ["max_tokens", "一次做不完", "continue"],
    ["max_turn_requests", "一次做不完", "continue"],
    ["version_mismatch", "版本对不上", "update"],
    ["unsupported_config", "版本对不上", "update"],
  ] as const) {
    const task = await sample("failed", reason);
    assert.equal(task.state, "failed");
    assert.deepEqual(taskFailure(task.reason), { text, action });
    assert.deepEqual(statusOf(task), { tone: "bad", text });
    assert.equal(statusOf(await sample("board", reason)).text, text);
  }
  const task = await sample("failed", "refusal");
  assert.equal(statusOf({ ...task, reason: "private-data" }).text, "意外停了");
  assert.equal(statusOf({ ...task, folderMissing: true }).text, "文件夹找不到了");
});

test("只有能恢复的会话明确提供 compact 时才能整理上下文", async () => {
  const task = await sample("failed", "context_exhausted");
  assert.ok(canCompact(task, true));
  assert.ok(!canCompact(task, false));
  assert.ok(!canCompact({ ...task, sessionId: undefined }, true));
  assert.ok(!canCompact({ ...task, commands: [] }, true));
  assert.ok(!canCompact(await sample("failed", "context_exhausted", true), true));
});
