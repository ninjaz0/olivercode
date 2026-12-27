/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentStatus, EngineEvent } from "@olivercode/contracts";
import { agentName, rememberAgent } from "./agents.ts";
import { type AppState, reduce } from "./store.ts";

test("自己加的 AI 显示用户起的名字，不露出内部编号", () => {
  const id = "custom-5b0c";
  assert.equal(agentName("codex"), "Codex");
  assert.equal(agentName(id), "自己加的 AI");
  rememberAgent({ agentId: id, name: "公司的 AI" } as AgentStatus);
  assert.equal(agentName(id), "公司的 AI");
  // A user cannot rename a built-in one by accident.
  rememberAgent({ agentId: "claude", name: "别的" } as AgentStatus);
  assert.equal(agentName("claude"), "Claude Code");
});

test("停用的 AI 从列表里去掉，其他不变", () => {
  const agents = new Map([
    ["codex", {}],
    ["claude", {}],
  ]) as unknown as AppState["agents"];
  const next = reduce(
    { agents } as AppState,
    { type: "agent_removed", agentId: "codex", seq: 1, at: 1 } as EngineEvent,
  );
  assert.deepEqual([...next.agents.keys()], ["claude"]);
  assert.equal(agents.size, 2);
});
