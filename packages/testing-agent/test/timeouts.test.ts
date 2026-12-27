import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate as nextTask } from "node:timers/promises";
import type { AgentEvent } from "@olivercode/agents";
import { type Script, testingAgent, trace } from "../src/index.ts";

type Method = NonNullable<Script["hangOn"]>[number];
function clock(t: TestContext, hangOn: Method[], requestMs: number | "default" = "default") {
  const root = mkdtempSync(join(tmpdir(), "acp-clock-"));
  const events: AgentEvent[] = [];
  const agent = testingAgent(
    root,
    { turns: [[{ op: "permission" }]], hangOn, resumeOnly: hangOn.includes("session/resume") },
    requestMs,
  )(root, (event) => events.push(event));
  // Only advance the client's request timers. The peer is a real process
  // and records receipt of each call before we advance the test clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(async () => {
    t.mock.timers.reset();
    try {
      await agent.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  const wait = (entry: string) =>
    t.waitFor(() => assert.ok(trace(root).includes(entry), entry), {
      interval: 10,
      timeout: 8000,
    });
  async function expire(method: Method, ms: number, operation: Promise<unknown>) {
    let settled = false;
    const finish = () => {
      settled = true;
    };
    void operation.then(finish, finish);
    await wait(`waiting ${method}`);
    t.mock.timers.tick(ms - 1);
    await nextTask();
    assert.equal(settled, false);
    assert.ok(!trace(root).includes(`cancelled ${method}`));
    t.mock.timers.tick(1);
    await wait(`cancelled ${method}`);
  }
  return { agent, events, expire };
}

for (const method of [
  "initialize",
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
] as const) {
  test(`${method} has its own 90 second startup deadline`, { timeout: 12000 }, async (t) => {
    const { agent, expire } = clock(t, [method]);
    if (method !== "initialize") await agent.status();
    const pending =
      method === "initialize"
        ? agent.status()
        : method === "session/new"
          ? agent.newSession()
          : method === "session/fork"
            ? agent.fork("s", { cursorId: "cursor-1", canFork: true, anchor: {} })
            : agent.resume("s");
    const result = assert.rejects(pending, { message: "startup_timeout" });
    await expire(method, 90_000, pending);
    await result;
  });
}
test("authentication waits ten minutes and reports a regular timeout", {
  timeout: 12000,
}, async (t) => {
  const { agent, expire } = clock(t, ["authenticate"]);
  await agent.status();
  const result = assert.rejects(agent.login("browser"), { message: "timeout" });
  await expire("authenticate", 600_000, result);
  await result;
});
for (const limit of ["default", 73] as const) {
  test(`optional reads time out as unknown and a long prompt can finish with requestMs=${limit}`, {
    timeout: 12000,
  }, async (t) => {
    const { agent, events, expire } = clock(
      t,
      ["auth/status", "session/options", "quota/status"],
      limit,
    );
    const ms = limit === "default" ? 15_000 : limit;
    const status = agent.status();
    await expire("auth/status", ms, status);
    await expire("session/options", ms, status);
    assert.equal((await status).login, "unknown");
    assert.deepEqual((await status).configOptions, []);
    await agent.newSession();
    const quota = agent.quota();
    await expire("quota/status", ms, quota);
    assert.deepEqual(await quota, { kind: "unknown" });
    const run = agent.prompt("开始");
    await t.waitFor(() => assert.ok(events.some((e) => e.type === "approval")), { timeout: 8000 });
    const approval = events.find((e) => e.type === "approval");
    assert.ok(approval);
    t.mock.timers.tick(3_600_000);
    await nextTask();
    assert.ok(!events.some((e) => e.type === "end"));
    agent.approve(approval.approval.requestId, "allow:1");
    assert.equal(await run, "end_turn");
  });
}
test("requestMs overrides both authentication and session creation deadlines", {
  timeout: 12000,
}, async (t) => {
  const { agent, expire } = clock(t, ["authenticate", "session/new"], 37);
  await agent.status();
  const login = assert.rejects(agent.login("browser"), { message: "timeout" });
  await expire("authenticate", 37, login);
  await login;
  const opening = assert.rejects(agent.newSession(), { message: "startup_timeout" });
  await expire("session/new", 37, opening);
  await opening;
});
