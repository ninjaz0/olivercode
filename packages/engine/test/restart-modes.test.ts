import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { trace } from "@olivercode/testing-agent";
import { fixture, gitPath, temporary } from "./fixture.ts";

for (const stage of ["between", "queued", "met", "accept"])
  test(`abrupt engine exit at ${stage} preserves one transcript, receipts and no automatic restart`, async (t) => {
    const temp = temporary(t);
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./crash-modes.ts", import.meta.url)), temp.root, gitPath, stage],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 76, result.stderr);
    const f = await fixture(t, { turns: [] }, 1, temp);
    const before = await f.conversation();
    assert.equal(before.turns.length, stage === "between" ? 1 : 2);
    assert.equal(
      before.entries.filter((e) => e.kind === "message" && e.role === "user").length,
      before.turns.length,
    );
    if (stage === "accept") {
      const entryId = before.entries.find((e) => e.kind === "plan")?.entryId;
      assert.ok(entryId);
      assert.equal(before.task.planReady, undefined);
      const approval = { type: "accept_plan", entryId, taskId: "t", commandId: "accept" } as const;
      const res = await f.send(approval);
      assert.ok(res.type === "receipt" && res.status === "interrupted");
      await assert.rejects(f.send({ ...approval, commandId: "second" }), /stale_plan/);
    } else {
      const start = await f.send({
        type: "create",
        taskId: "t",
        commandId: "start",
        agentId: "test",
        text: "先检查",
        projectDir: f.projectDir,
        goal: { text: "表格整理好" },
      });
      assert.ok(start.type === "receipt" && start.status === "done");
      assert.equal(before.task.goal?.state, stage === "met" ? "met" : "paused");
      assert.equal(before.task.goal?.round, stage === "met" ? 1 : 0);
    }
    await f.reopen();
    assert.deepEqual(await f.conversation(), before);
    assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, stage === "met" ? 2 : 1);
  });
