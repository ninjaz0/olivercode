import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { instanceFactory } from "../../agents/src/vendors/instance.ts";
import { fixture, temporary } from "./fixture.ts";

test("假 ACP 报告后台命令，独立停止不打断父任务，末尾输出不丢失", async (t) => {
  const temp = temporary(t);
  const peer = instanceFactory(
    {
      id: "test",
      driverId: "claude",
      adapterVersion: "0.120.1",
      command: process.execPath,
      args: [fileURLToPath(new URL("./background-peer.ts", import.meta.url))],
      env: { HOME: temp.root, USERPROFILE: temp.root, ELECTRON_RUN_AS_NODE: "1" },
    },
    {
      custom: false,
      secrets: ["simulated-token"],
      beforeStart: () => {},
      display: (options) => options,
      report: () => {},
    },
  );
  const f = await fixture(t, { turns: [] }, 1, temp, { agents: new Map([["test", peer]]) });
  await f.trust();
  await f.create();
  const taskId = "t",
    toolCallId = "cmd";
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation()).entries.some(
          (e) => e.kind === "tool" && e.backgroundCommand?.canStop && e.status === "in_progress",
        ),
      ),
    { timeout: 6000 },
  );
  const { task } = await f.conversation();
  const turnId = task.turnId;
  const output = () => f.send({ type: "output", taskId, turnId, toolCallId });
  await t.waitFor(async () => assert.match(JSON.stringify(await output()), /一二/));
  const stop = {
    type: "stop_command",
    taskId,
    turnId,
    toolCallId,
    asyncTaskId: "job",
    commandId: "stop-one",
  } as const;
  const invalid = await f.send({ ...stop, asyncTaskId: "unrelated", commandId: "invalid" });
  assert.ok(invalid.type === "receipt" && invalid.status === "failed");
  const started = Date.now();
  const steer = await f.send({ type: "steer", taskId, commandId: "extra", text: "慢慢来" });
  assert.ok(steer.type === "receipt" && steer.status === "done");
  const stopped = await f.send(stop);
  assert.ok(stopped.type === "receipt" && stopped.status === "done");
  t.diagnostic(`插话并停止一条命令耗时 ${Date.now() - started} 毫秒`);
  const result = await f.wait("completed");
  assert.ok(result.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
  assert.ok(result.entries.some((e) => e.kind === "message" && e.text === "父任务继续"));
  assert.match(JSON.stringify(await output()), /一二三/);
});
