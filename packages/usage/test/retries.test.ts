import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Quota, Task } from "@olivercode/contracts";
import { exhausted, hasQuota } from "../../engine/src/reminders.ts";
import { fixture } from "../../engine/test/fixture.ts";
import { trace } from "../../testing-agent/src/index.ts";
import { continuationQuota } from "../src/index.ts";

test("其他型号的余额不能触发预约，当前型号和共用额度都要够", () => {
  const pool = (poolId: string, remaining: number, modelIds?: string[]) => ({
    poolId,
    modelIds,
    meters: [{ meterId: "m", remaining }],
  });
  const quota: Quota = {
    kind: "known",
    pools: [pool("shared", 1), pool("one", 0, ["a"]), pool("two", 2, ["b"])],
  };
  assert.equal(hasQuota(continuationQuota(quota, "b")), true);
  assert.equal(exhausted(continuationQuota(quota, "a")), true);
  assert.equal(hasQuota(continuationQuota(quota, "other")), false);
  assert.equal(hasQuota(continuationQuota(quota)), false);
  quota.pools[0] = pool("shared", 0);
  assert.equal(hasQuota(continuationQuota(quota, "b")), false);
  assert.equal(exhausted(continuationQuota(quota, "b")), true);
});

// Observe the committed task event, including one that raced the initial read.
// Wall-clock polling does not model a delayed adapter reply.
async function taskWhen(f: Awaited<ReturnType<typeof fixture>>, ready: (task: Task) => boolean) {
  const next = Promise.withResolvers<Task>();
  const off = f.engine.subscribe((event) => {
    if (event.type === "task" && event.task.taskId === "t" && ready(event.task))
      next.resolve(event.task);
  });
  try {
    const current = (await f.conversation()).task;
    return ready(current) ? current : await next.promise;
  } finally {
    off();
  }
}
async function scheduled(f: Awaited<ReturnType<typeof fixture>>, attempt: number, at?: number) {
  const result = await taskWhen(
    f,
    (t) =>
      !!t.quotaNotice ||
      (!!t.quotaRetry &&
        t.quotaRetry.at !== undefined &&
        t.quotaRetry.at > Date.now() &&
        t.quotaRetry.attempt >= attempt),
  );
  assert.deepEqual(result.quotaRetry, { attempt, ...(at !== undefined && { at }) });
}
for (const scenario of ["ready", "insufficient", "stop", "changed", "untrust", "account"] as const)
  test(`额度复查跨重启只消费一次授权 ${scenario}`, async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const limited = { op: "limit" as const, resetsAt: new Date(now - 60000).toISOString() };
    const script = { turns: [[limited], [limited]], usedPercent: 100 };
    const f = await fixture(t, script);
    await f.trust();
    await f.create();
    await f.wait("quota_exhausted");
    const retry = async () => (await f.conversation()).task.quotaRetry;
    const count = (type: string) => trace(f.agentDir).filter((line) => line === type).length;
    await f.send({ type: "set_auto_resume", enabled: true, taskId: "t", commandId: "reserve" });
    await scheduled(f, 1, now + 120000);
    assert.equal(count("prompt"), 1);
    const probes = count("quota");
    if (scenario === "stop") await f.send({ type: "stop", taskId: "t", commandId: "stop" });
    if (scenario === "changed")
      await f.send({ type: "set_auto_resume", taskId: "t", enabled: false, commandId: "cancel" });
    if (scenario === "untrust")
      await f.send({ type: "untrust", projectDir: f.projectDir, commandId: "untrust" });
    if (scenario === "account")
      await f.send({ type: "logout", agentId: "test", commandId: "logout" });
    if (scenario !== "ready" && scenario !== "insufficient") {
      assert.equal(await retry(), undefined);
      const total = count("quota");
      now += 86400000;
      await f.reopen();
      assert.equal(count("quota"), total);
      assert.equal(count("prompt"), 1);
      return;
    }
    now += 119999;
    await f.reopen();
    assert.equal(count("quota"), probes);
    now += 1;
    await f.reopen();
    await scheduled(f, 2, now + 5 * 60000);
    now += 5 * 60000;
    await f.reopen();
    await scheduled(f, 3, now + 15 * 60000);
    assert.equal(count("prompt"), 1);
    now += 15 * 60000;
    if (scenario === "ready")
      await writeFile(
        join(f.agentDir, "script.json"),
        JSON.stringify({ ...script, usedPercent: 5 }),
      );
    await f.reopen();
    if (scenario === "ready") {
      await taskWhen(f, (t) => t.state !== "quota_exhausted" || !t.quotaRetry);
      assert.equal((await f.conversation()).turns.length, 2);
      await f.wait("quota_exhausted");
      assert.equal(await retry(), undefined);
    } else {
      await scheduled(f, 3);
      assert.equal((await f.conversation()).task.unread, true);
      assert.equal(count("quota"), probes + 3);
    }
    const last = count("quota");
    now += 86400000;
    await f.reopen();
    assert.equal(count("quota"), last);
    assert.equal(count("prompt"), scenario === "ready" ? 2 : 1);
  });

test("没有预约时到点只提醒，不检查、不重发，手动改发后不继承前一轮的预约", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const limit = { op: "limit" as const, resetsAt: new Date(now - 60000).toISOString() };
  const f = await fixture(t, { turns: [[limit], [limit]], usedPercent: 100 });
  await f.trust();
  await f.create();
  await f.wait("quota_exhausted");
  assert.equal((await taskWhen(f, (t) => !!t.quotaNotice)).quotaNotice, "due");
  const count = (type: string) => trace(f.agentDir).filter((l) => l === type).length;
  assert.equal(count("quota"), 1);
  await f.send({ type: "set_auto_resume", taskId: "t", commandId: "reserve", enabled: true });
  await scheduled(f, 1, now + 120000);
  await f.send({ type: "send", taskId: "t", commandId: "new-message", text: "换句话" });
  const changed = (await f.wait("quota_exhausted")).task;
  assert.equal(changed.autoResume, false);
  assert.equal(changed.quotaRetry, undefined);
  const probes = count("quota");
  now += 86400000;
  await f.reopen();
  assert.equal(count("prompt"), 2);
  assert.equal(count("quota"), probes);
});
