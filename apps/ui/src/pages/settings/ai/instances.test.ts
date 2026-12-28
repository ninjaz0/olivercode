/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { SetupApi } from "@olivercode/contracts";
import { MockEngine } from "../../../mock/engine.ts";
import { setupMock } from "../../../mock/setup.ts";
import { copy, problem } from "./text.ts";

test("同名实例不复制账号、模型或变量，模拟页面收到的只有变量名", async () => {
  const engine = new MockEngine("sai", false, true);
  const api = setupMock(engine);
  const events: unknown[] = [];
  api.subscribe((e) => events.push(SetupApi.events.parse(e)));
  const first = await api.addAccount({ name: "工作", driverId: "codex" });
  const second = await api.addAccount({
    name: "工作",
    driverId: "codex",
    shareWith: first.agentId,
  });
  const input = { agentId: first.agentId };
  const item = await api.configure({
    ...input,
    env: { KEY: "test-hidden-value" },
    models: [{ id: "x", label: "测试模型" }],
  });
  assert.equal(item.models?.[0]?.verification, "pending");
  await assert.rejects(api.configure({ ...input, defaultModelId: "x" }), {
    code: "unverified_model",
  });
  await api.testModel({ ...input, modelId: "x" });
  await api.configure({ ...input, defaultModelId: "x" });
  const status = SetupApi.methods.status.output.parse(await api.status({}));
  assert.ok(!JSON.stringify([status, events]).includes("test-hidden-value"));
  const other = status.agents.find((a) => a.agentId === second.agentId);
  assert.deepEqual(other?.envNames, []);
  assert.deepEqual(other?.models, []);
  assert.equal(other?.defaultModelId, undefined);
  assert.deepEqual((await api.loginImpact(input)).agentIds, [first.agentId, second.agentId]);
  const reply = await engine.request({ type: "agents" });
  assert.ok(reply.type === "agents");
  assert.equal(
    reply.agents.find((a) => a.status.agentId === first.agentId)?.status.models[0]?.name,
    "测试模型",
  );
  assert.deepEqual(
    reply.agents.find((a) => a.status.agentId === second.agentId)?.status.models,
    [],
  );
  await api.removeCustom(input);
  assert.ok(!(await api.status({})).agents.some((a) => a.agentId === first.agentId));
});
test("目录按平台提供确定的预览，不接受别的程序的确认编号", async () => {
  const api = setupMock();
  const list = SetupApi.methods.catalog.output.parse(await api.catalog({ source: "registry" }));
  assert.ok(list.items.some((i) => i.action === "manual"));
  for (const i of list.items.filter((i) => i.action === "install")) {
    const plan = await api.installPlan({ agentId: i.sourceId });
    assert.match(plan.integrity ?? "", /^[a-f0-9]{64}$/);
    assert.equal(plan.version, i.version);
    assert.equal(plan.source, i.source);
    assert.equal(plan.launch, i.command);
    const version = i.registryVersions?.[1];
    assert.ok(version);
    const previous = await api.installPlan({ agentId: i.sourceId, version });
    assert.equal(previous.version, version);
    assert.notEqual(previous.integrity, plan.integrity);
    assert.notEqual(previous.source, plan.source);
    await assert.rejects(api.install({ agentId: "buddy", runId: "wrong", planId: plan.planId }), {
      code: "plan_expired",
    });
  }
  const custom = await api.addCustom({ command: "demo", name: "demo", args: [], env: {} });
  await assert.rejects(api.configure({ agentId: custom.agentId, args: ["--skip-permissions"] }), {
    code: "unsafe_argument",
  });
  assert.equal(
    problem({ code: "unsafe_argument", message: "untrusted" }, copy.failedSave),
    copy.unsafe,
  );
  assert.equal(
    problem({ code: "unknown", message: "untrusted" }, copy.failedSave),
    copy.failedSave,
  );
});

test("模拟的收藏、颜色与超时可以分别重置，不复制到其他账号", async () => {
  const api = setupMock();
  const { agents } = await api.status({});
  const agent = agents[0];
  assert.ok(agent?.models?.length);
  const models = agent.models.map(({ id }, i) => ({ id, favorite: i === 1 }));
  const agentId = agent.agentId;
  const saved = await api.configure({
    agentId,
    models,
    color: "green",
    timeoutSeconds: 20,
    loginMethod: "chat-gpt",
    fallbackModelId: models[1]?.id,
  });
  assert.equal(saved.models?.[1]?.favorite, true);
  assert.equal(saved.color, "green");
  assert.equal(saved.timeoutSeconds, 20);
  const reset = await api.configure({ agentId, reset: true });
  assert.equal(reset.color, undefined);
  assert.equal(reset.loginGroupId, agent.loginGroupId);
  assert.equal(reset.loginMethod, undefined);
  assert.equal(reset.fallbackModelId, undefined);
});
