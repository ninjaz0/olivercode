import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Script, testingAgent, trace } from "@olivercode/testing-agent";
import { fixture, temporary } from "./fixture.ts";
import { processState } from "./process-state.ts";

async function setup(
  t: TestContext,
  hangOn: Script["hangOn"],
  probeConcurrency = 2,
  requestMs: number | "default" = "default",
) {
  const work = temporary(t);
  const dir = join(work.root, "controlled");
  const factory = testingAgent(dir, { turns: [[]], hangOn }, requestMs);
  const f = await fixture(t, { turns: [] }, 3, work, {
    agents: new Map([["test", factory]]),
    probeConcurrency,
  });
  const waitFor = (value: string, count = 1, timeout = 8000) =>
    t.waitFor(() => assert.equal(trace(dir).filter((line) => line === value).length, count), {
      timeout,
      interval: 15,
    });
  const pids = () =>
    trace(dir)
      .filter((line) => line.startsWith("start "))
      .map((line) => Number(line.slice(6)));
  const login = (commandId: string) =>
    f.send({ type: "login", agentId: "test", commandId, methodId: "browser" });
  const cancel = (loginCommandId: string, commandId = `cancel-${loginCommandId}`) =>
    f.send({ type: "cancel_login", commandId, loginCommandId });
  const account = async () => {
    const result = await f.send({ type: "agents" });
    assert.ok(result.type === "agents");
    return result.agents[0];
  };
  const clean = () => {
    assert.ok(!readdirSync(join(f.root, "data")).some((name) => name.startsWith("probe-")));
    for (const pid of pids()) assert.notEqual(processState(pid), "running");
    assert.ok(!trace(dir).includes("logout"));
  };
  return { f, waitFor, pids, login, cancel, account, clean };
}
test("startup_timeout reaches task, turn and inspection without marking the agent missing", async (t) => {
  const { f, account } = await setup(t, ["initialize"], 1, 50);
  await f.trust();
  await f.create();
  const failed = await f.wait("failed");
  assert.equal(failed.task.reason, "startup_timeout");
  assert.equal(failed.turns[0]?.reason, "startup_timeout");
  const inspect = await f.send({ type: "inspect", commandId: "inspect", agentId: "test" });
  assert.ok(
    inspect.type === "receipt" &&
      inspect.status === "failed" &&
      inspect.error === "startup_timeout",
  );
  assert.equal((await account())?.status.installed, null);
});
for (const method of ["initialize", "session/new"] as const) {
  test(`stop interrupts ${method} without waiting for the 90 second deadline`, {
    timeout: 12000,
  }, async (t) => {
    const { f, waitFor, clean } = await setup(t, [method]);
    await f.trust();
    await f.create();
    await waitFor(`waiting ${method}`);
    await f.send({ type: "stop", taskId: "t", commandId: "stop" });
    const stopped = await f.wait("stopped");
    assert.equal(stopped.task.reason, "stopped");
    assert.ok(stopped.turns[0]?.after);
    clean();
  });
}
test("cancel one login, preserve saved state, and replay its terminal receipt after restart", {
  timeout: 12000,
}, async (t) => {
  const { f, waitFor, login, cancel, pids, account, clean } = await setup(t, ["authenticate"]);
  await f.send({ type: "inspect", commandId: "check", agentId: "test" });
  const before = await account();
  assert.equal(before?.status.login, "authenticated");
  let updates = 0;
  const off = f.engine.subscribe((event) => {
    if (event.type === "agent") updates++;
  });
  const first = login("a");
  await waitFor("waiting authenticate");
  const second = login("b");
  await waitFor("waiting authenticate", 2);
  const [a, b] = pids().slice(1);
  assert.ok(a && b);
  const result = await Promise.all([cancel("a"), cancel("a")]);
  assert.deepEqual(result[0], result[1]);
  assert.ok(result[0]?.type === "receipt" && result[0].status === "done");
  assert.notEqual(processState(a), "running");
  assert.equal(processState(b), "running");
  const cancelled = await first;
  assert.ok(
    cancelled.type === "receipt" &&
      cancelled.status === "failed" &&
      cancelled.error === "cancelled",
  );
  assert.deepEqual(await account(), before);
  await cancel("b");
  assert.deepEqual(await second, { ...cancelled, commandId: "b" });
  off();
  assert.equal(updates, 0);
  clean();
  await f.reopen();
  assert.deepEqual(await login("a"), cancelled);
  assert.deepEqual(await account(), before);
  for (const id of ["a", "missing"]) {
    const response = await cancel(id, `again-${id}`);
    assert.ok(response.type === "receipt" && response.status === "done");
  }
  const invalid = await cancel("check");
  assert.ok(
    invalid.type === "receipt" &&
      invalid.status === "failed" &&
      invalid.error === "not_login_command",
  );
  assert.equal(pids().length, 3);
});
test("a queued login cancels before launch and a non-login probe cannot be cancelled", {
  timeout: 12000,
}, async (t) => {
  const { f, waitFor, login, cancel, pids, clean } = await setup(t, ["authenticate"], 1);
  const running = login("first");
  await waitFor("waiting authenticate");
  const queued = login("queued");
  const inspect = f.send({ type: "inspect", agentId: "test", commandId: "inspect" });
  const invalid = await cancel("inspect");
  assert.ok(
    invalid.type === "receipt" &&
      invalid.status === "failed" &&
      invalid.error === "not_login_command",
  );
  await cancel("queued");
  const skipped = await queued;
  assert.ok(
    skipped.type === "receipt" && skipped.status === "failed" && skipped.error === "cancelled",
  );
  assert.equal(pids().length, 1);
  await cancel("first");
  await running;
  const checked = await inspect;
  assert.ok(checked.type === "receipt" && checked.status === "done");
  assert.equal(pids().length, 2);
  clean();
});
test("authentication already completed wins a cancellation during quota lookup", {
  timeout: 12000,
}, async (t) => {
  const { waitFor, login, cancel, account, clean } = await setup(t, ["quota/status"]);
  const running = login("completed");
  await waitFor("waiting quota/status");
  const stopped = await cancel("completed");
  assert.ok(stopped.type === "receipt" && stopped.status === "done");
  const result = await running;
  assert.ok(result.type === "receipt" && result.status === "done");
  assert.equal((await account())?.status.login, "authenticated");
  const late = await cancel("completed", "late");
  assert.ok(late.type === "receipt" && late.status === "done");
  clean();
});
test("application shutdown cancels a login and its queued peer without another launch", {
  timeout: 12000,
}, async (t) => {
  const { f, waitFor, login, pids, clean } = await setup(t, ["authenticate"], 1);
  const first = login("first");
  await waitFor("waiting authenticate");
  const queued = login("queued");
  await f.engine.close();
  for (const result of await Promise.all([first, queued]))
    assert.ok(
      result.type === "receipt" && result.status === "failed" && result.error === "cancelled",
    );
  assert.equal(pids().length, 1);
  clean();
});

test("cancellation in the same tick as login never launches the adapter", async (t) => {
  const { login, cancel, pids, clean } = await setup(t, ["authenticate"]);
  const pending = login("early");
  const cancelled = await cancel("early");
  assert.ok(cancelled.type === "receipt" && cancelled.status === "done");
  const result = await pending;
  assert.ok(
    result.type === "receipt" && result.status === "failed" && result.error === "cancelled",
  );
  assert.deepEqual(pids(), []);
  clean();
});

test("a turn continues when all three information requests expire", {
  // Only the three protocol deadlines below run on the mock clock.
  timeout: 35_000,
}, async (t) => {
  const methods = ["auth/status", "session/options", "quota/status"] as const;
  const { f, waitFor, account } = await setup(t, [...methods]);
  await f.trust();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await f.create();
    for (const method of methods) {
      await waitFor(`waiting ${method}`, 1, 30_000);
      t.mock.timers.tick(15_000);
    }
  } finally {
    t.mock.timers.reset();
  }
  const result = await f.wait("completed");
  assert.deepEqual(result.task.quota, { kind: "unknown" });
  assert.equal((await account())?.status.login, "unknown");
});

for (const phase of ["idle", "running", "stale-login"] as const) {
  test(`an external sign-in check retires the previous ${phase} connection without losing history`, async (t) => {
    const f = await fixture(
      t,
      {
        turns: [
          phase === "idle"
            ? []
            : phase === "running"
              ? [{ op: "permission" }]
              : [{ op: "permission" }, { op: "login" }],
          [{ op: "text", text: "restored" }],
        ],
      },
      1,
      undefined,
      { idleTimeoutMs: 60_000 },
    );
    await f.trust();
    await f.create();
    const first = await f.wait(phase === "idle" ? "completed" : "awaiting_approval");
    const id = first.task.sessionId;
    const pid = Number(
      trace(f.agentDir)
        .find((l) => l.startsWith("start "))
        ?.slice(6),
    );
    assert.ok(id && pid > 1);
    if (phase === "idle") {
      await f.send({ type: "refresh_quota", agentId: "test", commandId: "quota" });
      assert.equal(processState(pid), "running");
    }
    const check = await f.send({ type: "inspect", agentId: "test", commandId: "external" });
    assert.ok(check.type === "receipt" && check.status === "done");
    if (phase !== "idle") {
      assert.equal(processState(pid), "running");
      const approval = first.entries.find((e) => e.kind === "approval")?.approval;
      assert.ok(approval);
      await f.send({
        type: "approve",
        taskId: "t",
        commandId: "approve",
        requestId: approval.requestId,
        optionId: "allow:1",
      });
      await f.wait(phase === "running" ? "completed" : "login_required");
    }
    assert.notEqual(processState(pid), "running");
    const current = await f.send({ type: "agents" });
    assert.ok(current.type === "agents" && current.agents[0]?.status.login === "authenticated");
    assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
    if (phase === "stale-login")
      await f.send({ type: "continue", taskId: "t", commandId: "next", text: "continue" });
    else await f.send({ type: "send", taskId: "t", commandId: "next", text: "next" });
    const next = await f.wait("completed");
    assert.equal(next.task.sessionId, id);
    assert.deepEqual(
      trace(f.agentDir).filter((l) => l.startsWith("resume ")),
      [`resume ${id}`],
    );
    assert.ok(next.entries.some((e) => e.kind === "message" && e.text === "restored"));
  });
}
