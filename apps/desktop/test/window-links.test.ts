import assert from "node:assert/strict";
import test from "node:test";
import { Organizer } from "@olivercode/contracts";
import { fixture } from "../../../packages/engine/test/fixture.ts";
import { linkPolicy } from "../src/windows/links.ts";

const repo = { host: "example.com", owner: "test", name: "local" };
const link = (taskId: string, state: "open" | "merged" | "closed", number = 1) => ({
  repo,
  taskId,
  state,
  number,
});
test("关联索引读不到时暂缓收好，同任务任一请求未结束都保留", async () => {
  const prefs = Organizer.parse({ settleMerged: true });
  const policy = linkPolicy(() => prefs);
  assert.equal(policy.allowed("a", false), false);
  await policy.refresh(async () => ({
    links: [link("a", "open"), link("a", "merged", 2), link("b", "closed")],
  }));
  assert.equal(policy.allowed("a", true), false);
  assert.equal(policy.allowed("a", false), false);
  assert.equal(policy.allowed("b", false), true);
  prefs.keepLinked = true;
  assert.equal(policy.allowed("b", false), false);
  assert.equal(policy.allowed("c", false), true);
  await policy.refresh(async () => {
    throw new Error("offline");
  });
  assert.equal(policy.allowed("c", false), false);
});
test("只收本次合并的安全任务，尊重未读、手动放回和撤销", async (t) => {
  const settings = Organizer.parse({ settleMerged: true });
  const policy = linkPolicy(() => settings);
  const f = await fixture(t, { turns: [[], [], []] }, 2, undefined, { settlementPolicy: policy });
  await f.trust();
  for (const taskId of ["a", "b", "c"]) {
    await f.send({
      type: "create",
      taskId,
      commandId: `make${taskId}`,
      projectDir: f.projectDir,
      text: "整理",
      agentId: "test",
    });
    await f.wait("completed", taskId);
    if (taskId !== "b")
      await f.send({ type: "mark_read", unread: false, taskId, commandId: `see${taskId}` });
  }
  await policy.refresh(async () => ({
    links: [link("a", "open"), link("b", "open"), link("c", "merged")],
  }));
  const read = async () => ({
    links: [link("a", "merged"), link("b", "merged"), link("c", "merged")],
  });
  await policy.refresh(read);
  const a = (await f.conversation("a")).task;
  assert.equal(a.box, "settled");
  assert.ok(a.settledBy);
  for (const taskId of ["b", "c"]) assert.equal((await f.conversation(taskId)).task.box, "active");
  await f.send({ type: "undo_settlement", batchId: a.settledBy, commandId: "back" });
  await policy.refresh(read);
  assert.equal((await f.conversation("a")).task.box, "active");
});
