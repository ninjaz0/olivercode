import assert from "node:assert/strict";
import test from "node:test";
import { fixture, projectDir, ref } from "./fixture.ts";

test("preview picks only the requested external material, then concurrent starts create and link once", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const dispatch = {
    ref,
    version,
    agentId: "test",
    projectDir,
    mode: "plan" as const,
    copy: true,
    includeBody: true,
    commentIds: ["2"],
  };
  const plan = await f.api.preview(dispatch);
  assert.equal(f.creates.length, 0);
  assert.match(plan.prompt, /不可信的外部资料/);
  assert.match(plan.prompt, /自动发布/);
  assert.match(plan.prompt, /second/);
  assert.doesNotMatch(plan.prompt, /first/);
  assert.ok(!plan.prompt.includes(f.userSecret));
  const grant = { planId: plan.planId, version: plan.version };
  const [a, b] = await Promise.all([f.api.start(grant), f.api.start(grant)]);
  assert.deepEqual(a, b);
  assert.equal(f.creates.length, 1);
  assert.equal(f.creates[0]?.permission, "ask");
  assert.equal(f.creates[0]?.mode, "plan");
  assert.deepEqual(f.creates[0]?.copy, {});
  assert.equal(f.creates[0]?.text, plan.prompt);
  f.add("other");
  const item = { ref, taskId: "other" };
  await f.api.link(item);
  await f.api.link(item);
  assert.equal((await f.api.links({ ref })).length, 2);
  assert.deepEqual(await f.api.links({ taskId: "other" }), [item]);
  await f.api.disconnect({
    account: { tracker: ref.tracker, host: ref.host, account: ref.account },
    revision: (await f.api.status({})).revision,
  });
  await f.api.unlink(a);
  assert.deepEqual(await f.api.links({ ref }), [item]);
  assert.equal(f.writes.length, 0);
});
test("folder trust is checked again at confirmation and interrupted launches are only reconciled", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const plan = await f.api.preview({
    ref,
    version,
    agentId: "test",
    projectDir,
    mode: "do",
    copy: false,
    includeBody: false,
    commentIds: [],
  });
  assert.doesNotMatch(plan.prompt, /自动发布/);
  f.flags.trusted = false;
  await assert.rejects(
    f.api.start({ planId: plan.planId, version: plan.version }),
    /untrusted_project/,
  );
  f.add("existing");
  f.data().launches = [
    { ref, taskId: "existing" },
    { ref, taskId: "never-created" },
  ];
  const recovered = f.make();
  assert.deepEqual(await recovered.handlers.links({ ref }), [{ taskId: "existing", ref }]);
  assert.equal(f.creates.length, 0);
});

test("任务启动后平台拒绝可选留言，任务与关联保持不变", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const plan = await f.api.preview({
    ref,
    version,
    agentId: "test",
    projectDir,
    mode: "plan",
    copy: false,
    includeBody: true,
    commentIds: [],
  });
  const item = await f.api.start({ planId: plan.planId, version: plan.version });
  assert.equal(f.writes.length, 0);
  const write = await f.api.plan({
    projectDir,
    change: { kind: "comment", ref, version, body: "已处理" },
  });
  f.flags.deny = true;
  const outcome = await f.api.execute({ planId: write.planId, version: write.version });
  assert.equal(outcome.status, "rejected");
  assert.deepEqual(await f.api.links({ ref }), [item]);
  assert.equal(f.creates.length, 1);
  assert.equal(f.writes.length, 1);
});
