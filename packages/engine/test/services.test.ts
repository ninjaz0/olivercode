import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { instanceFactory } from "../../agents/src/vendors/instance.ts";
import { fixture, gitPath, temporary } from "./fixture.ts";
import { processState } from "./process-state.ts";

// Finding the owner of a port starts PowerShell, which a busy hosted machine does slowly.
const patience = process.platform === "win32" ? 3 : 1;

async function setup(t: TestContext, scenario: string) {
  const temp = temporary(t);
  const factory = instanceFactory(
    {
      id: "test",
      driverId: scenario === "plain" ? "codex" : "claude",
      adapterVersion: "0.120.1",
      command: process.execPath,
      args: [fileURLToPath(new URL("./service-peer.mjs", import.meta.url)), scenario],
      env: { HOME: temp.root, USERPROFILE: temp.root, ELECTRON_RUN_AS_NODE: "1" },
    },
    { custom: false, secrets: [], beforeStart: () => {}, display: (o) => o, report: () => {} },
  );
  const f = await fixture(t, { turns: [] }, 1, temp, {
    agents: new Map([["test", factory]]),
    idleTimeoutMs: 50,
  });
  await f.trust();
  writeFileSync(join(f.projectDir, "answer.txt"), "0");
  await f.create();
  const command = async () => (await f.conversation()).task.backgroundCommands?.[0];
  const waiting = () =>
    t.waitFor(async () => assert.ok((await f.conversation()).task.waitingForCommand), {
      timeout: 11000 * patience,
    });
  const ready = async () => {
    await t.waitFor(async () => assert.equal((await f.conversation()).task.state, "completed"), {
      timeout: 12500 * patience,
    });
    return f.conversation();
  };
  const trigger = (file: string) => writeFileSync(join(f.projectDir, file), "");
  return { ...f, command, waiting, ready, trigger };
}
const taskId = "t";
const stop = (turnId: string) =>
  ({
    type: "stop_command",
    taskId,
    turnId,
    toolCallId: "runner",
    asyncTaskId: "job",
    commandId: "stop",
  }) as const;
const alive = (port: number) =>
  new Promise<boolean>((resolve) => {
    const req = get({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(1000, () => req.destroy()).on("error", () => resolve(false));
  });

test("网站监听后释放文件夹，原轮的服务跨空闲回收、同目录其他任务和下一句仍能查看、停止", async (t) => {
  const f = await setup(t, "dev");
  const { task } = await f.ready();
  const { turnId } = task;
  const port = (await f.command())?.port;
  assert.ok(port);
  assert.equal(await alive(port), true);
  await f.send({
    type: "create",
    taskId: "other",
    commandId: "other",
    projectDir: f.projectDir,
    agentId: "test",
    text: "另一个任务",
  });
  await f.wait("completed", "other");
  await f.send({ type: "send", taskId, commandId: "follow", text: "补充" });
  const next = await f.ready();
  assert.notEqual(next.task.turnId, turnId);
  assert.ok(next.entries.some((e) => e.kind === "message" && e.text === "收到补充。"));
  assert.ok(await alive(port));
  const read = () => f.send({ type: "output", taskId, turnId, toolCallId: "runner" });
  assert.match(JSON.stringify(await read()), new RegExp(String(port)));
  const invalid = await f.send({ ...stop(next.task.turnId), commandId: "bad" });
  assert.ok(invalid.type === "receipt" && invalid.status === "failed");
  const done = await f.send(stop(turnId));
  assert.ok(done.type === "receipt" && done.status === "done");
  await t.waitFor(async () => assert.equal(await alive(port), false));
  await t.waitFor(async () => assert.match(JSON.stringify(await read()), /已停止/));
  assert.equal(await f.command(), undefined);
});
test("慢测试后相隔一秒多的自主回合保留审批、文件差异与同轮撤回", async (t) => {
  const f = await setup(t, "test");
  await f.waiting();
  const { turnId } = (await f.conversation()).task;
  f.trigger(".finish");
  const pending = await f.wait("awaiting_approval");
  const requestId = pending.entries.find((e) => e.kind === "approval")?.approval.requestId;
  assert.ok(requestId);
  assert.equal(pending.task.waitingForCommand, undefined);
  assert.equal(pending.task.turnId, turnId);
  await f.send({ type: "approve", taskId, commandId: "yes", requestId, optionId: "yes" });
  const result = await f.ready();
  assert.equal(result.turns.length, 1);
  assert.ok(result.entries.some((e) => e.kind === "message" && e.text.includes("测试没通过")));
  assert.ok(result.entries.some((e) => e.kind === "message" && e.text.includes("已修好")));
  const diff = await f.send({ type: "diff", taskId, turnId, path: "answer.txt" });
  assert.ok(diff.type === "diff" && diff.after === "42");
  await f.send({ type: "undo", taskId, turnId, commandId: "undo" });
  assert.equal(readFileSync(join(f.projectDir, "answer.txt"), "utf8"), "0");
});
test("等命令期间未协商插话也能在原会话立即发新 prompt，选择不等后命令仍可管理", async (t) => {
  const f = await setup(t, "test");
  await f.waiting();
  const { turnId } = (await f.conversation()).task;
  await f.send({
    type: "enqueue",
    taskId,
    commandId: "more",
    queueId: "more",
    text: "补充",
    when: "next_step",
  });
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation()).entries.some(
          (e) => e.kind === "message" && e.text === "收到补充。",
        ),
      ),
    { timeout: 2500 },
  );
  await f.waiting();
  assert.ok(!existsSync(join(f.projectDir, ".finish")));
  await f.send({ type: "detach_commands", commandId: "release", taskId, turnId });
  assert.equal((await f.ready()).task.turnId, turnId);
  assert.ok(await f.command());
  await f.send(stop(turnId));
  assert.equal(await f.command(), undefined);
});
test("命令后来才监听也能结束等待，存档后没有服务残留", async (t) => {
  const f = await setup(t, "late");
  await f.waiting();
  f.trigger(".listen");
  await f.ready();
  const port = (await f.command())?.port;
  assert.ok(port && (await alive(port)));
  await f.send({ type: "set_box", taskId, box: "archived", commandId: "archive" });
  assert.equal(await f.command(), undefined);
  assert.equal(await alive(port), false);
});
test("完成后的自主回合不批准、不写文件，提示用户手动继续", async (t) => {
  const f = await setup(t, "wake");
  await f.ready();
  f.trigger(".finish");
  await t.waitFor(async () => assert.ok((await f.conversation()).task.backgroundResume), {
    timeout: 6500,
  });
  const c = await f.conversation();
  assert.equal(c.turns.length, 1);
  assert.ok(!c.entries.some((e) => e.kind === "approval"));
  assert.equal(readFileSync(join(f.projectDir, "answer.txt"), "utf8"), "0");
  await f.send({ type: "send", taskId, commandId: "resume", text: "继续" });
  assert.equal((await f.ready()).task.backgroundResume, undefined);
});
for (const action of ["delete", "untrust", "reopen", "logout", "switch_agent", "undo"] as const)
  test(`${action} 清理后台命令和显示`, async (t) => {
    const f = await setup(t, "dev");
    const {
      task: { turnId },
    } = await f.ready();
    const port = (await f.command())?.port;
    assert.ok(port && (await alive(port)));
    const commandId = "clean";
    if (action === "reopen") await f.reopen();
    else if (action === "logout" || action === "switch_agent") {
      const receipt =
        action === "logout"
          ? await f.send({ type: action, commandId, agentId: "test" })
          : await f.send({ type: action, commandId, agentId: "test", taskId });
      assert.ok(receipt.type === "receipt" && receipt.status === "done");
    } else if (action === "delete") await f.send({ type: action, taskId, commandId });
    else if (action === "untrust")
      await f.send({ type: action, projectDir: f.projectDir, commandId });
    else {
      const undo = { type: action, taskId, commandId, turnId } as const;
      const refusal = await f.send(undo);
      assert.ok(
        refusal.type === "receipt" &&
          refusal.status === "failed" &&
          refusal.error === "commands_running",
      );
      assert.ok(await alive(port));
      const done = await f.send({ ...undo, commandId: "confirmed", stopCommands: true });
      assert.ok(done.type === "receipt" && done.status === "done");
      assert.equal(existsSync(join(f.projectDir, "index.html")), false);
    }
    await t.waitFor(async () => assert.equal(await alive(port), false));
    if (action !== "delete") assert.equal(await f.command(), undefined);
  });

test("引擎突然退出，另起进程组的开发服务器随之结束，重开不复活旧状态", async (t) => {
  const temp = temporary(t);
  const file = join(temp.root, "project", ".owned");
  temp.cleanup.defer(() => {
    if (!existsSync(file)) return;
    for (const pid of JSON.parse(readFileSync(file, "utf8"))) {
      if (processState(pid) === "running") process.kill(pid, "SIGKILL");
    }
  });
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./service-crash.ts", import.meta.url)), temp.root, gitPath],
    { stdio: "ignore", timeout: 15000 },
  );
  assert.equal((await once(child, "exit"))[0], 79);
  const owned = JSON.parse(readFileSync(file, "utf8")) as number[];
  const port = Number(readFileSync(join(temp.root, "ready"), "utf8"));
  await t.waitFor(() => assert.ok(owned.every((pid) => processState(pid) !== "running")), {
    timeout: 5000,
  });
  assert.equal(await alive(port), false);
  const f = await fixture(t, { turns: [] }, 1, temp);
  const { task, entries } = await f.conversation();
  assert.equal(task.state, "completed");
  assert.equal(task.backgroundCommands, undefined);
  assert.ok(
    entries.some(
      (e) =>
        e.kind === "tool" && e.status === "cancelled" && e.backgroundCommand?.state === "stopped",
    ),
  );
});

test("其他转接器没有协商后台任务，普通回复直接结束", async (t) => {
  const f = await setup(t, "plain");
  const { task, entries } = await f.ready();
  assert.equal(task.backgroundCommands, undefined);
  assert.equal(task.waitingForCommand, undefined);
  assert.ok(entries.some((e) => e.kind === "message" && e.text === "收到补充。"));
});

for (const detach of [false, true])
  test(`网站和测试一起跑，测试完成后${detach ? "只拦下晚到的自主回合" : "继续接住同轮审批"}，网站保持运行`, async (t) => {
    const f = await setup(t, "mixed");
    await f.waiting();
    const { task } = await f.conversation();
    const port = task.backgroundCommands?.find((c) => c.id === "job")?.port;
    assert.ok(port && (await alive(port)));
    assert.equal(task.backgroundCommands?.find((c) => c.id === "short")?.port, undefined);
    if (detach) {
      await f.send({ type: "detach_commands", taskId, commandId: "leave", turnId: task.turnId });
      await f.ready();
    }
    f.trigger(".finish");
    if (detach) {
      await t.waitFor(async () => assert.ok((await f.conversation()).task.backgroundResume), {
        timeout: 6000,
      });
      assert.equal(readFileSync(join(f.projectDir, "answer.txt"), "utf8"), "0");
    } else {
      const pending = await f.wait("awaiting_approval");
      const requestId = pending.entries.find((e) => e.kind === "approval")?.approval.requestId;
      assert.ok(requestId);
      await f.send({ type: "approve", taskId, commandId: "yes", requestId, optionId: "yes" });
      await f.ready();
      assert.equal(readFileSync(join(f.projectDir, "answer.txt"), "utf8"), "42");
    }
    assert.equal(await alive(port), true);
    const result = await f.send(stop(task.turnId));
    assert.ok(result.type === "receipt" && result.status === "done");
  });

test("转接器报告自主续做失败时，不标成已完成", async (t) => {
  const f = await setup(t, "failure");
  await f.waiting();
  f.trigger(".finish");
  const result = await f.wait("failed");
  assert.equal(result.task.reason, "agent_failed");
  assert.equal(result.turns.length, 1);
});
