/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { Command, EngineEvent, EnginePort, Receipt } from "@olivercode/contracts";
import { currentRoute } from "../../../app/route.ts";
import { errorText } from "../../../composer/text.ts";
import { MockEngine } from "../../../mock/engine.ts";
import { accountFailure, loginsFor, openAgent } from "./login.ts";

function delayedEngine() {
  const requests: Command[] = [];
  const finish: ((error?: string) => void)[] = [];
  const engine: EnginePort = {
    request: async (cmd) => {
      assert.ok("commandId" in cmd);
      requests.push(cmd);
      return new Promise<Receipt>((resolve) =>
        finish.push((error) =>
          resolve({
            type: "receipt",
            commandId: cmd.commandId,
            status: error ? "failed" : "done",
            error,
          }),
        ),
      );
    },
    subscribe: () => () => {},
  };
  return { engine, requests, finish, logins: loginsFor(engine) };
}

test("切页不打断登录，多个入口只发一次，同一个请求只能取消一次", async () => {
  const { engine, logins, requests, finish } = delayedEngine();
  const changes: string[] = [];
  const unsubscribe = logins.subscribe(() =>
    changes.push(logins.get().get("anti")?.state ?? "idle"),
  );
  const original = logins.start("anti", "browser");
  unsubscribe();
  const fromTask = loginsFor(engine);
  assert.equal(fromTask.get().get("anti")?.state, "pending");
  await fromTask.start("anti", "another");
  const cancel = fromTask.cancel("anti");
  await logins.cancel("anti");
  assert.equal(requests.length, 2);
  const [login, cancellation] = requests;
  assert.ok(login?.type === "login" && cancellation?.type === "cancel_login");
  assert.equal(cancellation.loginCommandId, login.commandId);
  assert.notEqual(cancellation.commandId, login.commandId);
  assert.deepEqual(changes, ["pending"]);
  finish[0]?.("cancelled");
  finish[1]?.();
  await Promise.all([original, cancel]);
  assert.equal(logins.get().has("anti"), false);
});

test("取消和成功同时发生，无论回执先后都保留成功", async () => {
  for (const cancelFirst of [true, false]) {
    const { logins, finish } = delayedEngine();
    const original = logins.start("anti", "browser");
    const cancel = logins.cancel("anti");
    finish[cancelFirst ? 1 : 0]?.();
    await (cancelFirst ? cancel : original);
    finish[cancelFirst ? 0 : 1]?.();
    await Promise.all([cancel, original]);
    assert.equal(logins.get().get("anti")?.state, "done");
    logins.clear("anti");
    assert.equal(logins.get().has("anti"), false);
  }
});

test("取消后可以立刻重登，迟到的成功或失败都不能覆盖新请求", async () => {
  for (const error of [undefined, "timeout", "cancelled"]) {
    const { logins, finish } = delayedEngine();
    const original = logins.start("anti", "browser");
    const cancel = logins.cancel("anti");
    finish[1]?.();
    await cancel;
    const retry = logins.start("anti", "browser");
    const second = logins.get().get("anti");
    assert.equal(second?.state, "pending");
    finish[0]?.(error);
    await original;
    assert.equal(logins.get().get("anti"), second);
    finish[2]?.();
    await retry;
    assert.equal(logins.get().get("anti")?.state, "done");
  }
});

test("取消请求失败可以再取消，不会丢掉还在等的登录", async () => {
  const { logins, finish, requests } = delayedEngine();
  const original = logins.start("anti", "browser");
  const first = logins.cancel("anti");
  finish[1]?.("unavailable");
  await first;
  const state = logins.get().get("anti");
  assert.ok(state?.state === "pending" && !state.cancelling && state.cancelFailed);
  const retry = logins.cancel("anti");
  const command = requests[2];
  assert.ok(command?.type === "cancel_login" && command.loginCommandId === state.commandId);
  finish[0]?.("interrupted");
  finish[2]?.();
  await Promise.all([retry, original]);
  assert.equal(logins.get().has("anti"), false);
});

test("慢登录只取消指定 AI，计时结束不会补发成功事件，另一个 AI 照常登录", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const engine = new MockEngine("welcome", false, true, { slow: true });
  const events: EngineEvent[] = [];
  engine.subscribe((e) => events.push(e));
  const logins = loginsFor(engine);
  const a = logins.start("codex", "browser");
  const b = logins.start("claude", "browser");
  assert.equal(logins.get().get("claude")?.state, "pending");
  await logins.cancel("codex");
  await a;
  ctx.mock.timers.tick(15000);
  await b;
  assert.deepEqual(
    events.filter((e) => e.type === "agent").map((e) => e.status.agentId),
    ["claude"],
  );
  assert.equal(logins.get().get("claude")?.state, "done");
  assert.equal(logins.get().get("codex")?.state, undefined);
  const retry = logins.start("codex", "browser");
  ctx.mock.timers.tick(15000);
  await retry;
  assert.equal(logins.get().get("codex")?.state, "done");
});

test("启动、安装和登录失败给不同下一步，登录方式保留，重试能成功", async () => {
  for (const [failure, message, label] of [
    ["timeout", "登录超时了。", "重新登录"],
    ["startup_timeout", "启动太久了。", "再试一次"],
    ["not_installed", "没找到程序。", "去设置"],
  ] as const) {
    const engine = new MockEngine("signin", false, true, { failure });
    const logins = loginsFor(engine);
    await logins.start("anti", "browser");
    const result = logins.get().get("anti");
    assert.ok(result?.state === "failed");
    assert.equal(result.failure.message, message);
    assert.equal(result.failure.label, label);
    assert.equal(result.methodId, "browser");
    assert.equal(errorText({ code: failure === "timeout" ? "login_timeout" : failure }), message);
    await logins.start("anti", result.methodId);
    assert.equal(logins.get().get("anti")?.state, "done");
  }
});

test("查询超时只显示查不到，启动超时仍提示重试，未知错误不显示引擎原文", () => {
  for (const action of ["inspect", "refresh_quota"] as const) {
    assert.equal(accountFailure(action, new Error("timeout")), "unknown");
    assert.deepEqual(accountFailure(action, { code: "startup_timeout" }), {
      next: "retry",
      label: "再试一次",
      message: "启动太久了。",
    });
  }
  assert.deepEqual(accountFailure("login", "login_timeout"), accountFailure("login", "timeout"));
  assert.doesNotMatch(
    JSON.stringify(accountFailure("login", new Error("private-data"))),
    /private-data/,
  );
});

test("找不到程序时直达对应 AI 的设置", () => {
  openAgent("anti");
  assert.deepEqual(currentRoute(), { page: "settings", section: "ai/agent/anti" });
});

test("依次登录，只在前一个完成后继续，取消和离开页面停止后续登录", async () => {
  const { logins, requests, finish } = delayedEngine();
  const controller = new AbortController();
  async function run() {
    for (const id of ["claude", "codex", "anti"]) {
      void logins.start(id, "browser");
      if (!(await logins.wait(id, controller.signal))) return;
    }
  }
  const sequence = run();
  assert.equal(requests.length, 1);
  finish[0]?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2);
  finish[1]?.("cancelled");
  await sequence;
  assert.equal(requests.length, 2);
  const another = run();
  controller.abort();
  await another;
  finish[2]?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 3);
});
