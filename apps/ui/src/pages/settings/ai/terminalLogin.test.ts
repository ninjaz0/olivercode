/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AppClient, EnginePort, Request, TerminalInfo } from "@olivercode/contracts";
import { MockEngine } from "../../../mock/engine.ts";
import { setupMock } from "../../../mock/setup.ts";
import { terminalMock } from "../../../mock/terminal.ts";
import { loginMethod, loginsFor } from "./login.ts";

const method = { type: "terminal" } as const;
const id = "claude";

function model(failOnce = false) {
  const backend = new MockEngine("signin", false, true, { terminal: true });
  const requests: Request[] = [];
  const engine: EnginePort = {
    request(message) {
      requests.push(message);
      return backend.request(message);
    },
    subscribe: (fn) => backend.subscribe(fn),
  };
  const terminal = terminalMock({
    failOnce,
    slow: true,
    signedIn: (agent) => backend.signedIn(agent),
  });
  const logins = loginsFor(engine);
  const current = () => logins.get().get(id);
  const dialog = () => {
    const login = current();
    assert.ok(login?.state === "terminal");
    return login;
  };
  const open = async (service: AppClient["terminal"] = terminal) => {
    logins.signIn(id, method, service);
    await setImmediate();
    const info = dialog().info;
    assert.ok(info?.running);
    assert.equal(info.loginAgentId, id);
    return info.terminalId;
  };
  return { backend, engine, terminal, requests, logins, current, dialog, open };
}

test("登录入口先看终端标记，其次自动选第一个浏览器方法，都没有时交给 AI 自身", async () => {
  const { backend } = model();
  const { agents } = await setupMock().status({});
  const reply = await backend.request({ type: "agents" });
  assert.equal(reply.type, "agents");
  const claude = reply.agents.find((a) => a.status.agentId === id)?.status;
  const codex = reply.agents.find((a) => a.status.agentId === "codex")?.status;
  assert.ok(claude && codex);
  assert.equal(agents.find((a) => a.agentId === id)?.terminalLogin, true);
  assert.deepEqual(loginMethod(true, claude), method);
  assert.deepEqual(loginMethod(true, codex), method);
  assert.deepEqual(
    loginMethod(false, {
      ...codex,
      loginMethods: [...codex.loginMethods, { id: "second", name: "其他" }],
    }),
    { type: "browser", methodId: "browser" },
  );
  assert.equal(loginMethod(false, claude), undefined);
});

test("窗口与浏览器登录互斥，取消只关闭本次登录终端，不回显输入或复查账号", async () => {
  const { logins, engine, terminal, requests, current, open } = model();
  const terminalId = await open();
  const otherView = loginsFor(engine);
  otherView.signIn(id, method, terminal);
  await otherView.start(id, "browser");
  logins.clear(id);
  assert.equal((await terminal.list({})).terminals.length, 1);
  await terminal.input({ terminalId, data: "dummy-input" });
  assert.doesNotMatch((await terminal.replay({ terminalId })).data, /dummy-input/);
  await Promise.all([otherView.cancel(id), logins.cancel(id)]);
  assert.equal(current(), undefined);
  assert.deepEqual(requests, []);
  await assert.rejects(terminal.replay({ terminalId }), /terminal_missing/);
});

test("失败保留终端供查看，重试换新终端，只有 inspect 查到已登录才成功", async () => {
  const { terminal, dialog, requests, current, open } = model(true);
  const first = await open();
  await terminal.input({ terminalId: first, data: "\r" });
  await setImmediate();
  const failed = dialog();
  assert.equal(failed.phase, "failed");
  assert.equal(failed.info?.exitCode, 1);
  assert.match((await terminal.replay({ terminalId: first })).data, /failed/);
  await Promise.all([failed.retry(), failed.retry()]);
  await setImmediate();
  const second = dialog().info?.terminalId;
  assert.ok(second && second !== first);
  await assert.rejects(terminal.replay({ terminalId: first }), /terminal_missing/);
  const replay = await terminal.replay({ terminalId: second });
  const url = replay.data.match(/https:\/\/example\.invalid\/authorize\?session=[\da-f-]+/)?.[0];
  assert.ok(url && terminal.openLoginLink(url));
  await setImmediate();
  assert.equal(current()?.state, "done");
  assert.deepEqual(
    requests.map((m) => m.type),
    ["inspect", "agents", "inspect", "agents"],
  );
  assert.deepEqual((await terminal.list({})).terminals, []);
});

test("正常退出但账号仍未登录时不能当成成功", async () => {
  const { open, dialog } = model();
  const terminal = terminalMock({ slow: true });
  const terminalId = await open(terminal);
  await terminal.input({ terminalId, data: "\r" });
  await setImmediate();
  assert.equal(dialog().info?.exitCode, 0);
  assert.equal(dialog().phase, "failed");
  await dialog().close();
});

test("创建登录终端时取消，晚到的终端也会关掉", async () => {
  const { terminal, logins, current, requests } = model();
  const start = Promise.withResolvers<void>();
  const created = Promise.withResolvers<void>();
  logins.signIn(id, method, {
    ...terminal,
    login: async (input) => {
      start.resolve();
      await created.promise;
      return terminal.login(input);
    },
  });
  await start.promise;
  const cancel = logins.cancel(id);
  created.resolve();
  await cancel;
  assert.equal(current(), undefined);
  assert.equal((await terminal.list({})).terminals.length, 0);
  assert.deepEqual(requests, []);
});

test("登录程序很快退出，旧的启动回包不会覆盖复查；复查期间取消后迟到的结果不重开窗口", async () => {
  const { engine, terminal, logins, current, dialog, requests } = model();
  const inspect = Promise.withResolvers<void>();
  const request = engine.request;
  engine.request = async (input) => {
    if (input.type === "inspect") await inspect.promise;
    return request(input);
  };
  logins.signIn(id, method, {
    ...terminal,
    login: async (input) => {
      const info = await terminal.login(input);
      await terminal.input({ terminalId: info.terminalId, data: "\r" });
      return info;
    },
  });
  await setImmediate();
  assert.equal(dialog().phase, "checking");
  await dialog().close();
  inspect.resolve();
  await setImmediate();
  assert.deepEqual(
    requests.map((r) => r.type),
    ["inspect"],
  );
  assert.equal(current(), undefined);
});

test("拒绝显示其他 AI 的终端，启动和关闭错误只用已知文案", async () => {
  const { terminal, logins, current, dialog } = model();
  const info: TerminalInfo = {
    terminalId: "other",
    title: "private-data",
    projectDir: "private-data",
    running: true,
    startedAt: 1,
    urls: [],
  };
  logins.signIn(id, method, { ...terminal, login: async () => info });
  await setImmediate();
  assert.equal(dialog().phase, "failed");
  assert.equal(dialog().info, undefined);
  assert.doesNotMatch(dialog().error ?? "", /private-data/);
  await dialog().close();
  assert.equal(current(), undefined);
  let calls = 0;
  logins.signIn(id, method, {
    ...terminal,
    close: async (input) => {
      if (!calls++) throw new Error("private-data");
      return terminal.close(input);
    },
  });
  await setImmediate();
  await dialog().close();
  assert.equal(dialog().phase, "failed");
  assert.doesNotMatch(dialog().error ?? "", /private-data/);
  await dialog().close();
  assert.equal(current(), undefined);
  assert.equal(calls, 2);
});
