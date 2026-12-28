import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type Script, testingAgent, trace } from "@olivercode/testing-agent";
import { fixture, gitPath, temporary } from "./fixture.ts";

const on = { resumeAfterRestart: () => true };
const script: Script = {
  turns: [
    [{ op: "text", text: "开始了" }, { op: "hang" }],
    [{ op: "text", text: "接着做完了" }],
    [{ op: "text", text: "又一次" }],
  ],
};
// "running" already covers the backup before the AI has been told anything.
async function started(t: TestContext, f: Awaited<ReturnType<typeof fixture>>, taskId = "t") {
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation(taskId)).entries.some(
          (e) => e.kind === "message" && e.text === "开始了",
        ),
      ),
    { timeout: 30_000, interval: 15 },
  );
}
const prompts = async (f: Awaited<ReturnType<typeof fixture>>, taskId = "t") =>
  (await f.conversation(taskId)).turns.length;

test("a normal quit continues the running task and the one behind it, once", async (t) => {
  const f = await fixture(t, script, 3, undefined, on);
  await f.trust();
  await f.create("first");
  await started(t, f, "first");
  await f.create("second");
  await f.wait("queued", "second");
  await f.reopen();
  await f.wait("completed", "first");
  await f.wait("completed", "second");
  assert.equal(await prompts(f, "first"), 2);
  assert.equal(await prompts(f, "second"), 2);
  const { turns } = await f.conversation("first");
  assert.ok((turns.at(-1)?.startedAt ?? 0) >= (turns[0]?.endedAt ?? 0));
  // Finished work is not touched by the launch after that.
  await f.reopen();
  assert.equal(await prompts(f, "first"), 2);
});
test("nothing continues while the setting is off, even if it is turned on later", async (t) => {
  let enabled = false;
  const f = await fixture(t, script, 3, undefined, { resumeAfterRestart: () => enabled });
  await f.trust();
  await f.create();
  await started(t, f);
  await f.reopen();
  await f.wait("interrupted");
  enabled = true;
  await f.reopen();
  await f.wait("interrupted");
  assert.equal(await prompts(f), 1);
});
test("turning the setting off before the next launch wins", async (t) => {
  let enabled = true;
  const f = await fixture(t, script, 3, undefined, { resumeAfterRestart: () => enabled });
  await f.trust();
  await f.create();
  await started(t, f);
  const options = f.engine;
  await options.close();
  enabled = false;
  await f.reopen();
  await f.wait("interrupted");
  enabled = true;
  await f.reopen();
  await f.wait("interrupted");
  assert.equal(await prompts(f), 1);
});
test("a task the user had stopped, and a crash, wait for the user", async (t) => {
  const f = await fixture(t, script, 3, undefined, on);
  await f.trust();
  await f.create();
  await started(t, f);
  await f.send({ type: "stop", commandId: "stop", taskId: "t" });
  await f.wait("stopped");
  await f.reopen();
  assert.equal((await f.wait("stopped")).turns.length, 1);

  const crashed = crash(t);
  const g = await fixture(t, { turns: [[]] }, 3, crashed, on);
  await g.wait("interrupted");
  await g.reopen();
  await g.wait("interrupted");
  assert.equal(await prompts(g), 1);
});
test("a request that was waiting for the user is withdrawn, never answered for them", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [
        [
          { op: "permission", kind: "edit", title: "写文件", paths: ["a.txt"] },
          { op: "write", name: "a.txt", text: "不该出现" },
        ],
        [{ op: "text", text: "先问你" }],
      ],
    },
    3,
    undefined,
    on,
  );
  await f.trust();
  await f.create();
  await f.wait("awaiting_approval");
  await f.reopen();
  const { entries, task } = await f.wait("interrupted");
  assert.equal(await prompts(f), 1);
  const approvals = entries.flatMap((e) => (e.kind === "approval" ? [e.approval] : []));
  assert.deepEqual(
    approvals.map(({ status, selected }) => ({ status, selected })),
    [{ status: "cancelled", selected: undefined }],
  );
  assert.equal(task.pending, undefined);
  assert.equal(existsSync(join(f.projectDir, "a.txt")), false);
});
test("AIs that arrive after the engine opened still get their task back", async (t) => {
  const workspace = temporary(t);
  const agents = new Map([["test", testingAgent(join(workspace.root, "agent"), script)]]);
  const empty = new Map<string, ReturnType<typeof testingAgent>>();
  const options = { ...on, agents };
  const f = await fixture(t, script, 3, workspace, options);
  await f.trust();
  await f.create();
  await started(t, f);
  await f.engine.close();
  // The desktop app opens the engine first and adds its AIs a moment later.
  const later = await fixture(t, script, 3, workspace, { ...on, agents: empty });
  await later.wait("interrupted");
  await later.engine.updateSettings({ agents });
  await later.wait("completed");
  assert.equal(await prompts(later), 2);
});
test("a task the user already moved on with is left alone", async (t) => {
  const workspace = temporary(t);
  const agents = new Map([["test", testingAgent(join(workspace.root, "agent"), script)]]);
  const f = await fixture(t, script, 3, workspace, { ...on, agents });
  await f.trust();
  await f.create();
  await started(t, f);
  await f.engine.close();
  const later = await fixture(t, script, 3, workspace, { ...on, agents: new Map() });
  await later.wait("interrupted");
  await later.send({ type: "set_box", commandId: "archive", taskId: "t", box: "archived" });
  await later.engine.updateSettings({ agents });
  assert.equal(await prompts(later), 1);
});
function crash(t: TestContext, stage: "approval" | "reply" = "approval") {
  const workspace = temporary(t);
  mkdirSync(join(workspace.root, "project"), { recursive: true });
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./crash.ts", import.meta.url)), workspace.root, gitPath, stage],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, stage === "reply" ? 75 : 73, result.stderr);
  return workspace;
}

test("单独允许后只续接一次已收到回答的原会话，不重放请求", async (t) => {
  const workspace = crash(t, "reply");
  const f = await fixture(t, { turns: [[], [{ op: "echo" }]] }, 3, workspace, {
    ...on,
    resumeInterrupted: () => true,
  });
  const { turns, entries } = await f.wait("completed");
  assert.equal(turns.length, 2);
  assert.ok(turns[0]?.sessionId && turns[0].sessionId === turns[1]?.sessionId);
  assert.ok(
    entries.some(
      (e) =>
        e.kind === "message" &&
        e.role === "assistant" &&
        e.text.includes("检查已完成的工作") &&
        !e.text.includes("start"),
    ),
  );
  await f.reopen();
  const calls = trace(f.agentDir);
  assert.equal(calls.filter((x) => x.startsWith("new ")).length, 1);
  assert.equal(calls.filter((x) => x.startsWith("resume ")).length, 1);
  assert.equal(calls.filter((x) => x === "prompt").length, 2);
});
for (const reason of ["默认关闭", "这个项目没打开", "外部改动", "待同意"]) {
  test(`意外退出后仍停下：${reason}`, async (t) => {
    const workspace = crash(t, reason === "待同意" ? "approval" : "reply");
    if (reason === "外部改动") writeFileSync(join(workspace.root, "project", "新内容"), "另外写的");
    const f = await fixture(t, script, 3, workspace, {
      resumeAfterRestart: ({ projectDir }) =>
        reason !== "这个项目没打开" || projectDir === "另一个项目",
      resumeInterrupted: () => reason !== "默认关闭",
    });
    assert.equal((await f.conversation()).task.state, "interrupted");
    assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 1);
  });
}
