import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AppSettings, textDay } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const model = { mode: "model", agentId: "test", modelId: "default" } as const;
const request = {
  type: "generate_text",
  requestId: "1",
  purpose: "commit",
  input: "修正文档",
} as const;
const report = { type: "usage", from: 0, to: 8_640_000_000_000_000, bucket: "day" } as const;

test("text jobs require opt-in, isolate the session, reject sensitive paths and count one request across retries", async (t) => {
  const f = await fixture(t, {
    turns: [],
    readTurn: [{ op: "usage" }, { op: "text", text: "修正日期" }],
  });
  assert.deepEqual(await f.send(request), {
    type: "generate_text",
    requestId: "1",
    source: "local",
    text: "",
  });
  await f.engine.updateSettings({ textModels: { commit: model, speech: model } });
  for (const paths of [["sub/.env.local"], ["private.pem"], ["C:\\data\\id_rsa"]]) {
    const result = await f.send({ ...request, paths });
    assert.ok(result.type === "generate_text" && result.source === "local");
  }
  assert.deepEqual(trace(f.agentDir), []);
  const [a, b] = await Promise.all([f.send(request), f.send(request)]);
  assert.deepEqual(a, b);
  assert.ok(a.type === "generate_text" && a.source === "model" && a.text === "修正日期");
  assert.ok(trace(f.agentDir).includes('text-only {"tools":[]}'));
  assert.ok(trace(f.agentDir).includes("initial mode read"));
  await f.reopen();
  await f.engine.updateSettings({ textModels: { commit: model } });
  await f.send(request);
  assert.equal(trace(f.agentDir).filter((e) => e === "prompt").length, 1);
  const usage = await f.send(report);
  assert.ok(usage.type === "usage" && usage.completedTasks === 0);
  assert.deepEqual(usage.smallJobs, [
    {
      purpose: "commit",
      agentId: "test",
      modelId: "default",
      calls: 1,
      totalTokens: 0,
      unknownCalls: 1,
      costUsd: 0.002,
    },
  ]);
  assert.deepEqual(await f.send({ type: "tasks" }), { type: "tasks", tasks: [] });
});

test("a hand rename while a title is being generated wins even when it restores the original title", async (t) => {
  const f = await fixture(
    t,
    {
      turns: [[], []],
      readTurn: [
        { op: "wait", ms: 350 },
        { op: "text", text: "迟到的标题" },
      ],
    },
    3,
    undefined,
    { textModels: { title: model, commit: model } },
  );
  await f.trust();
  await f.create();
  await t.waitFor(() => assert.ok(trace(f.agentDir).includes('text-only {"tools":[]}')));
  await f.send({ type: "rename", taskId: "t", commandId: "hand", title: "开始" });
  await f.send(request);
  const done = await f.wait("completed");
  assert.equal(done.task.title, "开始");
  assert.equal(done.task.titleEdited, true);
  assert.ok(!JSON.stringify(done).includes("迟到的标题"));
});
for (const op of ["tool", "timeout", "drift"] as const)
  test(`text-only failure keeps speech locally without retry: ${op}`, async (t) => {
    const f = await fixture(
      t,
      {
        turns: [],
        ignoreMode: op === "drift",
        readTurn: [
          op === "tool" ? { op: "tool" } : { op: "wait", ms: 4000 },
          { op: "text", text: "不能采纳" },
        ],
      },
      3,
      undefined,
      { textModels: { speech: model }, smallJobTimeoutMs: op === "timeout" ? 80 : 3000 },
    );
    const answer = await f.send({ ...request, purpose: "speech" });
    assert.deepEqual(answer, {
      type: "generate_text",
      requestId: "1",
      text: "修正文档",
      source: "local",
    });
    assert.ok(trace(f.agentDir).filter((e) => e === "prompt").length <= 1);
    if (op === "drift") assert.ok(!trace(f.agentDir).includes("prompt"));
  });

test("cheap mode uses the least expensive advertised priced model, no automatic provider retries", async (t) => {
  const { testingAgent } = await import("@olivercode/testing-agent");
  const { temporary } = await import("./fixture.ts");
  const { join } = await import("node:path");
  const existing = temporary(t);
  const dir = join(existing.root, "small");
  const agent = testingAgent(dir, {
    agentId: "claude",
    turns: [],
    modelIds: ["unpriced", "claude-haiku-4-5-20251001", "claude-haiku-5-5"],
    readTurn: [{ op: "text", text: "fix/title" }],
  });
  const f = await fixture(t, { turns: [] }, 3, existing, {
    agents: new Map([["claude", agent]]),
    textModels: { branch: { mode: "cheap" } },
  });
  await f.send({ type: "inspect", commandId: "inspect", agentId: "claude" });
  const result = await f.send({ ...request, purpose: "branch" });
  assert.ok(result.type === "generate_text" && result.text === "fix/title");
  assert.ok(trace(dir).includes("config model claude-haiku-5-5"));
  assert.equal(trace(dir).filter((l) => l === "prompt").length, 1);
});

test("各用途独立限次，重试不扣，调整上限和重启不清空，跨本机零点重置", async (t) => {
  const defaults = AppSettings.parse({}).textLimits;
  assert.deepEqual(defaults, {
    title: 100,
    branch: 50,
    commit: 50,
    pull_request: 50,
    speech: 200,
    suggestion: 100,
  });
  assert.equal(AppSettings.safeParse({ textLimits: { commit: -1 } }).success, false);
  assert.equal(AppSettings.safeParse({ textLimits: { title: 1.5 } }).success, false);
  const limits = { ...defaults, commit: 1, speech: 1, branch: 0 };
  const f = await fixture(
    t,
    { turns: [], readTurn: [{ op: "text", text: "valid" }] },
    3,
    undefined,
    {
      textModels: { commit: model, speech: model, branch: model },
      textLimits: limits,
    },
  );
  let at = new Date(2026, 2, 29, 23, 59, 58).getTime();
  t.mock.method(Date, "now", () => at);
  async function run(purpose: "speech" | "commit" | "branch", requestId: string) {
    const answer = await f.send({ ...request, purpose, requestId });
    assert.ok(answer.type === "generate_text");
    return answer.source;
  }
  assert.equal(await run("speech", "s1"), "model");
  assert.equal(await run("speech", "s2"), "local");
  assert.equal(await run("branch", "b1"), "local");
  assert.deepEqual(await Promise.all([run("commit", "c1"), run("commit", "c2")]), [
    "model",
    "local",
  ]);
  await f.reopen();
  assert.equal(await run("speech", "s3"), "local");
  assert.equal(await run("commit", "c3"), "local");
  await f.engine.updateSettings({ textLimits: { ...limits, speech: 2 } });
  assert.equal(await run("speech", "s1"), "local");
  assert.equal(await run("speech", "s2"), "model");
  assert.equal(await run("speech", "s4"), "local");
  const today = textDay(at);
  const usage = await f.send({ ...report, ...today });
  assert.ok(usage.type === "usage");
  assert.deepEqual(
    usage.smallJobs?.map((r) => [r.purpose, r.calls]),
    [
      ["speech", 2],
      ["commit", 1],
    ],
  );
  at = today.to;
  assert.equal(await run("commit", "c3"), "model");
  assert.equal(await run("speech", "s4"), "model");
  assert.deepEqual(await f.send({ ...report, ...today }), usage);
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 5);
});

test("旧版共享限额按当日真实调用拆分，用完一种不占另一种", async (t) => {
  const limits = AppSettings.parse({ textLimits: { speech: 1, commit: 1 } }).textLimits;
  const f = await fixture(
    t,
    { turns: [], readTurn: [{ op: "text", text: "valid" }] },
    3,
    undefined,
    {
      textModels: { commit: model, speech: model },
      textLimits: limits,
    },
  );
  await f.engine.close();
  const raw = new DatabaseSync(join(f.root, "data", "engine.sqlite"));
  const at = Date.now();
  const insert = raw.prepare("INSERT INTO records(bucket,id,body) VALUES(?,?,?)");
  insert.run("smallLimits", String(Math.floor(at / 86400000)), "30");
  insert.run(
    "smallJobs",
    "old",
    JSON.stringify({ purpose: "speech", agentId: "test", modelId: "default", at }),
  );
  raw.close();
  await f.reopen();
  const full = await f.send({ ...request, purpose: "speech" });
  assert.ok(full.type === "generate_text" && full.source === "local");
  const allowed = await f.send({ ...request, requestId: "2" });
  assert.ok(allowed.type === "generate_text" && allowed.source === "model");
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 1);
});

test("项目文案模型覆盖全局，保留项目助手限制和本地回退", async (t) => {
  let app = AppSettings.parse({});
  const f = await fixture(
    t,
    { turns: [], readTurn: [{ op: "text", text: "修复导航" }] },
    3,
    undefined,
    { appSettings: () => app },
  );
  const { projectDir } = f;
  app = AppSettings.parse({ projectSettings: { [projectDir]: { git: { writer: model } } } });
  const result = await f.send({ ...request, projectDir });
  assert.ok(result.type === "generate_text" && result.source === "model");
  app = AppSettings.parse({ ...app, projectAllowedAgents: { [projectDir]: [] } });
  const blocked = await f.send({ ...request, projectDir, requestId: "2" });
  assert.ok(blocked.type === "generate_text" && blocked.source === "local");
  const other = await f.send({ ...request, projectDir: join(projectDir, "other"), requestId: "3" });
  assert.ok(other.type === "generate_text" && other.source === "local");
  assert.equal(trace(f.agentDir).filter((x) => x === "prompt").length, 1);
});

test("英语翻译沿用口述授权、每日次数和禁用工具的会话", async (t) => {
  const f = await fixture(t, { turns: [], readTurn: [{ op: "text", text: "Hello!" }] });
  const q = { ...request, purpose: "speech" as const, translateToEnglish: true, input: "你好" };
  const off = await f.send(q);
  assert.ok(off.type === "generate_text" && off.source === "local" && off.text === "你好");
  await f.engine.updateSettings({
    textModels: { speech: model },
    textLimits: AppSettings.parse({ textLimits: { speech: 1 } }).textLimits,
  });
  const translated = await f.send({ ...q, requestId: "en" });
  assert.ok(
    translated.type === "generate_text" &&
      translated.source === "model" &&
      translated.text === "Hello!",
  );
  const limit = await f.send({ ...q, requestId: "normal", translateToEnglish: false });
  assert.ok(limit.type === "generate_text" && limit.source === "local");
  assert.equal(trace(f.agentDir).filter((e) => e === "prompt").length, 1);
});

test("独立文案服务沿用口述翻译要求，项目停用后不发出请求", async (t) => {
  const prompts: string[] = [];
  const settings = AppSettings.parse({});
  const f = await fixture(t, { turns: [] }, 2, undefined, {
    appSettings: () => settings,
    textModels: { speech: { mode: "service", serviceId: crypto.randomUUID(), modelId: "sample" } },
    textGenerator: async (_choice, prompt, _signal, claim) => {
      if (!claim()) return;
      prompts.push(prompt);
      return { text: "Please open the file." };
    },
  });
  const q = {
    ...request,
    projectDir: f.projectDir,
    purpose: "speech" as const,
    translateToEnglish: true,
    input: "请打开文件。",
  };
  const result = await f.send(q);
  assert.ok(result.type === "generate_text" && result.source === "model");
  assert.match(prompts[0] ?? "", /只返回英文译文/);
  assert.doesNotMatch(prompts[0] ?? "", /保留原意和语言/);
  settings.projectAllowedAgents = { [f.projectDir]: [] };
  const denied = await f.send({ ...q, requestId: "2" });
  assert.ok(
    denied.type === "generate_text" && denied.source === "local" && denied.text === q.input,
  );
  assert.equal(prompts.length, 1);
});
