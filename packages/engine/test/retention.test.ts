import assert from "node:assert/strict";
import test from "node:test";
import { type Entry, RAW_INPUT_LIMIT } from "@olivercode/contracts";
import { storedTool } from "../src/steps.ts";
import { fixture } from "./fixture.ts";

test("过期思考随步骤估算和清理，不再可查找、回放或恢复，不动待答问题", async (t) => {
  const hidden = "仅用于过期思考";
  const f = await fixture(t, {
    turns: [
      [
        { op: "thought", text: hidden },
        { op: "text", text: "保留回答" },
      ],
      [{ op: "thought", text: "还在等用户" }, { op: "question" }],
    ],
  });
  await f.trust();
  await f.create();
  const initial = await f.wait("completed");
  const recorded = initial.entries.filter((e) => e.kind === "message" && e.role === "thought");
  assert.ok(recorded.length > 0);
  await f.create("pending");
  await f.wait("awaiting_answer", "pending");
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 45 * 86400000);
  const estimate = await f.send({ type: "step_estimate", requestId: "thoughts", days: 30 });
  assert.ok(estimate.type === "step_estimate" && estimate.bytes >= Buffer.byteLength(hidden));
  assert.equal(estimate.count, recorded.length);
  assert.ok(JSON.stringify(await f.conversation()).includes(hidden));
  await f.engine.updateSettings({ keepStepsDays: 30 });
  assert.ok(JSON.stringify(await f.conversation("pending")).includes("还在等用户"));
  clock.mock.restore();
  await f.reopen();
  const result = await f.conversation();
  assert.ok(!JSON.stringify(result).includes(hidden));
  assert.ok(JSON.stringify(result).includes("保留回答"));
  assert.ok(
    !JSON.stringify(await f.send({ type: "events", after: 0, limit: 1000 })).includes(hidden),
  );
  const search = await f.send({ type: "find", taskId: "t", text: hidden });
  assert.ok(search.type === "find" && !search.matches.length);
});
test("过大工具输入和差异只缩短显示记录，保留路径和行数，原始权限预览不动", () => {
  const tool: Extract<Entry, { kind: "tool" }> = {
    kind: "tool",
    entryId: "e",
    turnId: "r",
    taskId: "t",
    toolCallId: "call",
    at: 0,
    status: "completed",
    title: "编辑",
    rawInput: "字".repeat(RAW_INPUT_LIMIT + 30),
    command: "x".repeat(RAW_INPUT_LIMIT + 1),
    paths: [],
    diffs: [],
    rawInputTruncated: false,
    detailsMissing: false,
  };
  const bounded = storedTool(tool);
  assert.equal(bounded.rawInput?.length, RAW_INPUT_LIMIT);
  assert.equal(bounded.command, undefined);
  assert.equal(bounded.rawInputTruncated, true);
  tool.diffs = [{ path: "草图.md", oldText: "a\nb", newText: "诗".repeat(60000) }];
  const large = storedTool(tool);
  assert.equal(large.diffs.length, 0);
  assert.deepEqual(large.paths, ["草图.md"]);
  assert.deepEqual(large.diffLines, [{ path: "草图.md", oldLines: 2, newLines: 1 }]);
  assert.equal(tool.diffs[0]?.newText.length, 60000);
});
