import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createQuitFlow } from "../src/quit.ts";
import { createRecovery } from "../src/recovery.ts";

test("quit waits a second for a visible UI, suppresses duplicates and respects cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  const quit = createQuitFlow({
    canAskUI: () => true,
    askUI: () => events.push("ask"),
    askSystem: async () => {
      events.push("native");
      return false;
    },
    finish: () => events.push("stop"),
  });
  quit.request();
  quit.request();
  t.mock.timers.tick(999);
  assert.deepEqual(events, ["ask"]);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.deepEqual(events, ["ask", "native"]);
  quit.request();
  quit.sheet(true);
  t.mock.timers.tick(30000);
  quit.sheet(false);
  quit.request();
  quit.fromUI();
  quit.shutdown();
  assert.deepEqual(events, ["ask", "native", "ask", "ask", "stop"]);
});

test("losing the renderer falls back once, shutdown does not wait for an open dialog", async () => {
  const response = Promise.withResolvers<boolean>();
  let asks = 0,
    stops = 0;
  const quit = createQuitFlow({
    canAskUI: () => true,
    askUI: () => {},
    askSystem: () => {
      asks++;
      return response.promise;
    },
    finish: () => stops++,
  });
  quit.request();
  quit.sheet(true);
  const native = quit.fallback();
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
