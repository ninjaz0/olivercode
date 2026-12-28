/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Command, type EnginePort } from "@olivercode/contracts";
import { goalText, launchBatch } from "./launch.ts";

test("只把开头独立的 /目标 和 /goal 当成本地目标，空目标不会变成普通消息", () => {
  assert.equal(goalText("  /目标   没有错字\n也没有坏链接  "), "没有错字\n也没有坏链接");
  assert.equal(goalText("/goal check"), "check");
  assert.equal(goalText("/GOAL\tcheck"), "check");
  assert.equal(goalText("/目标  "), "");
  for (const text of ["提到 /goal 做完", "/goals", "/目标文件", "> /goal 停下", "/goal/文件"])
    assert.equal(goalText(text), undefined);
});

const common = { projectDir: "D:\\咖啡", text: "检查目录", permission: "ask" } as const;
test("同一批并行开始、标题和起点一致，单个失败不挡住其他 AI", async () => {
  const commands: Extract<Command, { type: "create" }>[] = [];
  const first = Promise.withResolvers<void>();
  const engine: EnginePort = {
    subscribe: () => () => {},
    async request(message) {
      const cmd = Command.parse(message);
      assert.equal(cmd.type, "create");
      commands.push(cmd);
      if (cmd.agentId === "a") await first.promise;
      if (cmd.agentId === "b") throw new Error("startup_timeout");
      return { type: "receipt", commandId: cmd.commandId, status: "accepted" };
    },
  };
  const launch = launchBatch(engine, ["a", "b", "a", "c"], { ...common, copy: { base: "dev" } });
  assert.deepEqual(
    commands.map((c) => c.agentId),
    ["a", "b", "c"],
  );
  first.resolve();
  const { started, failed } = await launch;
  assert.deepEqual(failed, ["b"]);
  assert.deepEqual(started, [commands[0]?.taskId, commands[2]?.taskId]);
  assert.equal(new Set(commands.map((c) => c.taskId)).size, 3);
  assert.equal(new Set(commands.map((c) => c.commandId)).size, 3);
  for (const c of commands) {
    assert.ok(c.batchId && c.batchId === commands[0]?.batchId);
    assert.equal(c.title, common.text);
    assert.equal(c.copy?.base, "dev");
  }
});

test("至少两个不同的 AI，每个各用一份，失败回执都要报出来", async () => {
  const sent: string[] = [];
  const engine: EnginePort = {
    subscribe: () => () => {},
    async request(message) {
      assert.equal(message.type, "create");
      assert.deepEqual(message.copy, {});
      sent.push(message.agentId);
      return {
        type: "receipt",
        commandId: message.commandId,
        status: message.agentId === "a" ? "failed" : "interrupted",
      };
    },
  };
  await assert.rejects(launchBatch(engine, ["a", "a"], common), /too_few_agents/);
  assert.deepEqual(sent, []);
  const result = await launchBatch(engine, ["a", "b"], common);
  assert.deepEqual(sent, ["a", "b"]);
  assert.deepEqual(result, { started: [], failed: ["a", "b"] });
});
