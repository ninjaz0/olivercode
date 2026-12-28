import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import { AppSettings, limitPermission } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

test("组织上限对项目默认、手选、旧任务和重新设置都生效，项目账号名单不自动改选", async (t) => {
  const settings = AppSettings.parse({ newTask: { permission: "ask" } });
  const { trust, send, wait, projectDir, conversation, reopen } = await fixture(
    t,
    { turns: [[{ op: "text", text: "收到" }]] },
    3,
    undefined,
    { permissionCeiling: "edit", appSettings: () => settings },
  );
  const root = await realpath(projectDir);
  settings.projectSettings = { [root]: { permission: "all" } };
  await trust();
  await send({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "one",
    text: "你好",
    projectDir,
  });
  assert.equal((await wait("completed")).task.permission, "edit");
  await assert.rejects(
    send({ type: "set_permission", taskId: "t", commandId: "raise", permission: "all" }),
    /permission_restricted/,
  );
  await reopen();
  assert.equal((await conversation()).task.permission, "edit");
  settings.projectAllowedAgents = { [root]: ["other"] };
  await assert.rejects(
    send({ type: "send", taskId: "t", text: "继续", commandId: "more" }),
    /agent_disabled_for_project/,
  );
  assert.equal((await conversation()).task.agentId, "test");
  assert.equal(limitPermission("auto", "edit"), "ask");
  assert.equal(limitPermission("edit", "auto"), "ask");
  assert.equal(limitPermission("ask", "all"), "ask");
});

test("断开保留原文，交接按长度带上首问和最近内容，零预算只发新请求", async (t) => {
  let budget = 80;
  const { trust, send, wait, projectDir, conversation } = await fixture(
    t,
    {
      turns: [
        [{ op: "text", text: "早".repeat(500) + "最近的内容" }],
        [{ op: "echo" }],
        [{ op: "echo" }],
      ],
    },
    3,
    undefined,
    { handoffChars: () => budget },
  );
  await trust();
  await send({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "one",
    text: "首问",
    projectDir,
  });
  await wait("completed");
  for (const round of ["first", "second"]) {
    await send({
      type: "clear_context",
      disconnect: true,
      commandId: "close" + round,
      taskId: "t",
    });
    const current = await conversation();
    assert.equal(current.task.sessionId, undefined);
    assert.ok(current.entries.some((e) => e.kind === "message" && e.text === "首问"));
    assert.ok(
      current.entries.some((e) => e.kind === "divider" && e.divider === "session_disconnected"),
    );
    await send({ type: "send", taskId: "t", text: "本次要求", commandId: "send" + round });
    const after = await wait("completed");
    const last = after.entries.findLast((e) => e.kind === "message" && e.role === "assistant");
    assert.ok(last?.kind === "message");
    if (budget) {
      assert.ok(
        last.text.includes("首问") && last.text.includes("最近的内容") && last.text.length < 145,
        last.text,
      );
    } else assert.equal(last.text, "本次要求");
    budget = 0;
  }
});
