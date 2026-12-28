/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppSettings, Task } from "@olivercode/contracts";
import { batches, completed } from "../../../app/batches.ts";
import { taskList } from "../../../app/list.ts";
import { boardGroups } from "../../board/model.ts";
import { looksLikeSecret } from "../SecretPaste.ts";

test("侧栏、指挥台不重复统计帮手，审批单独列入等你", () => {
  const parent = Task.parse({
    taskId: "p",
    turnId: "1",
    agentId: "test",
    projectDir: "/a",
    workDir: "/a",
    createdAt: 0,
    updatedAt: 0,
    state: "running",
    quota: { kind: "unknown" },
  });
  const child = Task.parse({
    ...parent,
    taskId: "c",
    turnId: "2",
    state: "awaiting_approval",
    delegate: {
      parentTaskId: "p",
      rootTaskId: "p",
      parentTurnId: "1",
      requestId: "r",
      depth: 1,
      copy: false,
    },
  });
  const tasks = new Map([
    ["p", parent],
    ["c", child],
  ]);
  const groups = boardGroups(tasks, ["p", "c"], true);
  assert.deepEqual(groups.active, [parent]);
  assert.deepEqual(groups.shown, [parent]);
  assert.deepEqual(groups.waiting, [child]);
  const rows = taskList(
    { tasks, groups: new Map(), projects: new Map() },
    AppSettings.parse({}).sidebar,
    false,
    new Set(),
  );
  assert.equal(rows.filter((r) => "taskId" in r).length, 1);

  const side = Task.parse({ ...child, taskId: "side", sideOf: "p", delegate: undefined });
  tasks.set(side.taskId, side);
  parent.state = "awaiting_answer";
  const second = Task.parse({ ...child, taskId: "second" });
  tasks.set(second.taskId, second);
  const mixed = boardGroups(tasks, ["p", "c", "side", "second"], true);
  assert.deepEqual(mixed.shown, [parent]);
  assert.deepEqual(mixed.waiting, [parent]);
  assert.deepEqual(mixed.cards, [parent, child, second]);

  const copy = {
    kind: "copy",
    method: "files",
    state: "ready",
    leftOut: [],
    canUndoPutBack: false,
  } as const;
  const member = Task.parse({ ...parent, workspace: copy, batchId: "b", state: "completed" });
  const peer = Task.parse({ ...member, taskId: "peer" });
  const helper = Task.parse({ ...child, workspace: copy, batchId: "b" });
  const list = new Map([helper, side, member, peer].map((t) => [t.taskId, t]));
  const batch = batches(list).get("b");
  assert.deepEqual(batch?.members, [member, peer]);
  assert.equal(batch?.picking, false);
  assert.deepEqual(boardGroups(list, [], false).waiting, [helper]);
  peer.state = "awaiting_approval";
  const waiting = boardGroups(list, [], false);
  assert.equal(waiting.waiting.length, 1);
  assert.equal(waiting.cards.length, 2);
  peer.state = helper.state = "completed";
  assert.equal(completed(helper), false);
  assert.equal(batches(list).get("b")?.picking, true);
});
test("多行粘贴拦住常见密钥、证书和变量，不拦普通文字", () => {
  for (const text of [
    "export SERVICE_API_KEY=secretvalue",
    "先检查\nTOKEN=abc123456",
    "-----BEGIN PRIVATE KEY-----",
    "密钥=ABC123456",
    "sk-proj-12345678901234567890",
    "Bearer 12345678901234567",
  ])
    assert.ok(looksLikeSecret(text));
  for (const text of ["请解释 API_KEY 是干什么的", "给我一个密钥卡片", "src/index.ts"])
    assert.ok(!looksLikeSecret(text));
});
