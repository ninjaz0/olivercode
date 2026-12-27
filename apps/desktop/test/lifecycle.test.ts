import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createQuitFlow } from "../src/quit.ts";
import { createRecovery } from "../src/recovery.ts";

test("an idle launch exits on the same turn, with no probe or timer, even for a silent page", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stops = 0;
  const quit = createQuitFlow({
    needsConfirmation: () => false,
    canAskUI: () => assert.fail(),
    probe: () => assert.fail(),
    askUI: () => assert.fail(),
    askSystem: () => assert.fail(),
    finish: () => stops++,
  });
  quit.request();
  assert.equal(stops, 1);
  quit.request();
  quit.ready(1);
  quit.shutdown();
  t.mock.timers.tick(30000);
  assert.equal(stops, 1);
});

test("work can finish during a probe without leaving an empty prompt", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let active = true;
  const calls: string[] = [];
  const quit = createQuitFlow({
    needsConfirmation: () => active,
    canAskUI: () => true,
    probe: (id) => calls.push(`probe ${id}`),
    askUI: () => assert.fail(),
    askSystem: () => assert.fail(),
    finish: () => calls.push("stop"),
  });
  quit.request();
  t.mock.timers.tick(3999);
  active = false;
  quit.ready(2);
  assert.deepEqual(calls, ["probe 1"]);
  quit.ready(1);
  t.mock.timers.tick(4000);
  assert.deepEqual(calls, ["probe 1", "stop"]);
});

test("4s timeout owns the confirmation even when a stale page answers during or after cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  const answer = Promise.withResolvers<boolean>();
  const quit = createQuitFlow({
    needsConfirmation: () => true,
    canAskUI: () => true,
    probe: (id) => events.push(`probe${id}`),
    askUI: () => events.push("ask"),
    askSystem: async () => {
      events.push("native");
      return answer.promise;
    },
    finish: () => events.push("stop"),
  });
  quit.request();
  quit.request();
  t.mock.timers.tick(3999);
  assert.deepEqual(events, ["probe1"]);
  t.mock.timers.tick(1);
  quit.ready(1);
  quit.request();
  quit.fromUI();
  assert.deepEqual(events, ["probe1", "native"]);
  answer.resolve(false);
  await nextTurn();
  quit.ready(1);
  quit.request();
  quit.ready(1);
  assert.deepEqual(events, ["probe1", "native", "probe2"]);
  quit.ready(2);
  quit.fromUI();
  assert.deepEqual(events, ["probe1", "native", "probe2", "ask", "stop"]);
});

test("a slow visible page wins before 4s and keeps its sheet through hiding or losing responsiveness", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  const quit = createQuitFlow({
    needsConfirmation: () => true,
    canAskUI: () => true,
    probe: (id) => events.push(`probe${id}`),
    askUI: () => events.push("ask"),
    askSystem: async () => {
      events.push("native");
      return true;
    },
    finish: () => events.push("stop"),
  });
  quit.request();
  t.mock.timers.tick(3999);
  quit.ready(1);
  quit.ready(1);
  t.mock.timers.tick(1001);
  await quit.fallback();
  quit.sheet(true);
  await quit.fallback();
  quit.request();
  t.mock.timers.tick(30000);
  quit.ready(2, true);
  assert.deepEqual(events, ["probe1", "ask", "probe2"]);
  quit.sheet(false);
  quit.request();
  quit.ready(3);
  quit.fromUI();
  quit.shutdown();
  assert.deepEqual(events, ["probe1", "ask", "probe2", "probe3", "ask", "stop"]);
});

test("a new quit survives dismissal in flight, with only one owner even if hidden", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const order of ["reply first", "dismissal first", "hidden after dismissal", "no reply"]) {
    const events: string[] = [];
    const quit = createQuitFlow({
      needsConfirmation: () => true,
      canAskUI: () => true,
      probe: (id) => events.push(`probe${id}`),
      askUI: () => events.push("ask"),
      askSystem: async () => {
        events.push("native");
        return false;
      },
      finish: () => events.push("stop"),
    });
    quit.request();
    quit.ready(1);
    quit.sheet(true);
    quit.request();
    await quit.fallback(); // The previous sheet may still be visible.
    if (order !== "reply first") quit.sheet(false);
    if (order === "hidden after dismissal") await quit.fallback();
    if (order === "no reply") t.mock.timers.tick(4000);
    quit.ready(2, false);
    if (order === "reply first") quit.sheet(false);
    quit.ready(1);
    quit.ready(2);
    t.mock.timers.tick(30000);
    const native = order === "hidden after dismissal" || order === "no reply";
    assert.deepEqual(events, ["probe1", "ask", "probe2", native ? "native" : "ask"], order);
  }
});

test("a repeat while the sheet is still open cannot reopen it after cancellation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asks = 0;
  const quit = createQuitFlow({
    needsConfirmation: () => true,
    canAskUI: () => true,
    probe: () => {},
    askUI: () => asks++,
    askSystem: () => assert.fail(),
    finish: () => assert.fail(),
  });
  quit.request();
  quit.ready(1);
  quit.sheet(true);
  quit.request();
  quit.sheet(false);
  quit.ready(2, true); // The page answered before the user clicked Cancel.
  t.mock.timers.tick(30000);
  assert.equal(asks, 1);
  assert.equal(quit.pending(), false);

  quit.request();
  quit.ready(3);
  quit.sheet(true);
  quit.request();
  quit.sheet(false);
  quit.request(); // An explicit request after Cancel supersedes the old check.
  quit.ready(4, true);
  quit.ready(5, false);
  t.mock.timers.tick(30000);
  assert.equal(asks, 3);
});

test("unresponsive or hidden pages yield to the system immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  let visible = true;
  const quit = createQuitFlow({
    needsConfirmation: () => true,
    canAskUI: () => visible,
    probe: (id) => events.push(`probe${id}`),
    askUI: () => assert.fail(),
    askSystem: async () => {
      events.push("native");
      return false;
    },
    finish: () => assert.fail(),
  });
  quit.request();
  await quit.fallback();
  quit.ready(1);
  visible = false;
  quit.request();
  await nextTurn();
  t.mock.timers.tick(4000);
  assert.deepEqual(events, ["probe1", "native", "native"]);
});

test("losing the renderer falls back once, shutdown does not wait for an open dialog", async () => {
  const response = Promise.withResolvers<boolean>();
  let asks = 0,
    stops = 0;
  const quit = createQuitFlow({
    needsConfirmation: () => true,
    canAskUI: () => true,
    probe: () => {},
    askUI: () => {},
    askSystem: () => {
      asks++;
      return response.promise;
    },
    finish: () => stops++,
  });
  quit.request();
  quit.ready(1);
  quit.sheet(true);
  const native = quit.lost();
  await quit.fallback();
  quit.shutdown();
  assert.equal(stops, 1);
  response.resolve(false);
  await native;
  quit.request();
  assert.equal(asks, 1);
  assert.equal(stops, 1);
});

test("a crash dismisses the previous notification before offering retry, and a failed start needs user input", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  const dismissed = Promise.withResolvers<void>();
  const recovery = createRecovery({
    async start() {
      events.push("start");
      if (events.length > 1) throw new Error("startup");
    },
    recovered: () => events.push("ready"),
    notify(signal) {
      events.push("notice");
      signal.addEventListener("abort", () => events.push("abort"));
      return dismissed.promise;
    },
    async retry(limited) {
      events.push(limited ? "limit" : "retry");
      return false;
    },
    quit: () => events.push("stop"),
  });
  recovery.crashed();
  await nextTurn();
  t.mock.timers.tick(500);
  recovery.crashed();
  await nextTurn();
  assert.deepEqual(events, ["start", "ready", "notice", "abort", "start"]);
  dismissed.resolve();
  await nextTurn();
  assert.deepEqual(events.slice(-2), ["retry", "stop"]);
  recovery.close();
});

test("the automatic restart limit expires after a minute and shutdown cancels late notices", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0,
    starts = 0,
    prompts = 0;
  t.mock.method(performance, "now", () => now);
  const recovery = createRecovery({
    async start() {
      starts++;
    },
    recovered() {},
    async notify() {
      prompts++;
    },
    async retry() {
      prompts++;
      return false;
    },
    quit() {},
  });
  for (now of [0, 1000, 2000, 60001]) {
    recovery.crashed();
    await nextTurn();
  }
  recovery.close();
  t.mock.timers.tick(1000);
  assert.equal(starts, 4);
  assert.equal(prompts, 0);
});
