import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { waitFor } from "../../testing-agent/test/wait.ts";
import { hasQuota } from "../src/reminders.ts";
import { fixture } from "./fixture.ts";

const expired = new Date(1000).toISOString();
const limited = { op: "limit" as const, resetsAt: expired };
const enable = {
  type: "set_auto_resume",
  taskId: "t",
  enabled: true,
  commandId: "enable",
} as const;
test("mixed meters need positive evidence and no conflicting exhaustion", () => {
  assert.equal(hasQuota({ kind: "unknown" }), false);
  for (const meter of [
    {},
    { usedPercent: 0, remaining: 0 },
    { used: 5, limit: 5 },
    { status: "exhausted", remaining: 2 },
  ])
    assert.equal(
      hasQuota({
        kind: "known",
        pools: [
          {
            poolId: "p",
            meters: [
              { meterId: "a", remaining: 5 },
              { meterId: "b", ...meter },
            ],
          },
        ],
      }),
      false,
    );
});
for (const scenario of ["task", "global", "unknown", "empty", "revoked", "stop", "wake"] as const)
  test(`automatic continuation ${scenario} checks quota once and never loops`, async (t) => {
    const { send, create, trust, wait, conversation, agentDir, reopen, engine } = await fixture(
      t,
      {
        turns: [[limited], [limited]],
        usedPercent: scenario === "empty" ? 100 : 10,
        noQuotaData: scenario === "unknown",
      },
      3,
      undefined,
      { autoResumeQuota: scenario === "global" || scenario === "stop" },
    );
    await trust();
    const claimed = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const off = engine.subscribe((event) => {
      if (event.type !== "receipt" || event.receipt.taskId) return;
      if (event.receipt.status === "accepted") claimed.resolve();
      else if (event.receipt.status === "done") checked.resolve();
      else checked.reject(new Error(JSON.stringify(event.receipt)));
    });
    await create();
    if (scenario !== "global" && scenario !== "stop") {
      await wait("quota_exhausted");
      if (scenario === "wake")
        await send({
          type: "set_box",
          taskId: "t",
          box: "snoozed",
          wakeOnQuota: true,
          commandId: "s",
        });
      else await send(enable);
    }
    await claimed.promise;
    if (scenario === "revoked") await send({ ...enable, enabled: false, commandId: "disable" });
    if (scenario === "stop") await send({ type: "stop", commandId: "stop", taskId: "t" });
    await checked.promise;
    off();
    assert.ok(trace(agentDir).filter((l) => l === "quota").length >= 2);
    const again = scenario === "task" || scenario === "global";
    if (again) await wait("quota_exhausted");
    await waitFor(t, async () => {
      const result = await conversation();
      assert.equal(result.task.state, "quota_exhausted");
      assert.equal(result.task.box, "active");
      assert.equal(result.turns.length, again ? 2 : 1);
      if (!again)
        assert.equal(result.task.quota.kind, scenario === "unknown" ? "unknown" : "known");
    });
    const first = (await conversation()).turns[0];
    await reopen();
    assert.equal(trace(agentDir).filter((l) => l === "prompt").length, again ? 2 : 1);
    assert.equal(trace(agentDir).filter((l) => l === "quota").length, again ? 3 : 2);
    if (again) assert.equal((await conversation()).task.sessionId, first?.sessionId);
  });
test("startup catches a missed reminder and a changed global setting", async (t) => {
  let enabled = false;
  const { trust, create, send, wait, conversation, reopen } = await fixture(
    t,
    { turns: [[limited], [{ op: "echo" }]] },
    3,
    undefined,
    { autoResumeQuota: () => enabled },
  );
  await trust();
  await create();
  await wait("quota_exhausted");
  await send({
    type: "set_box",
    taskId: "t",
    box: "snoozed",
    wakeAt: Date.now() + 1,
    commandId: "later",
  });
  enabled = true;
  await reopen();
  assert.equal((await wait("completed")).turns.length, 2);
  assert.equal((await conversation()).task.box, "active");
});
