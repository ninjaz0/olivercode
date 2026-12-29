import assert from "node:assert/strict";
import test from "node:test";
import type { DeviceRequest } from "@olivercode/contracts";
import { createDevices } from "../src/index.ts";
import { fake, png } from "./fake.ts";

const taskId = "task",
  turnId = "turn",
  deviceId = "avd:Pixel_10";
const scope = { taskId, turnId };
const open = { name: "device_open", args: { deviceId } } as const;
const session = (result: { untrusted: string }) => String(JSON.parse(result.untrusted).sessionId);
function control() {
  const f = fake();
  const firstUpdate = Promise.withResolvers<void>();
  const hub = createDevices({
    ...f.options,
    notify: () => firstUpdate.resolve(),
    thumbnail: () => "eA==",
  });
  const api = hub.handlers;
  const call = (device: DeviceRequest["device"], turn = turnId) =>
    hub.call({ taskId, turnId: turn, device }, new AbortController().signal);
  return { ...f, hub, api, call, firstUpdate: firstUpdate.promise };
}

test("AI 从未同意到允许本轮，取图、滑动、读标签，轮次结束撤销，旧请求不能关闭下一次会话", async () => {
  const { api, hub, call, commands } = control();
  await api.deviceCheck({});
  const view = await api.deviceOpen({ taskId, deviceId });
  const request = call(open);
  const prompt = (await api.devicePending({ taskId })).prompt;
  assert.ok(prompt);
  await assert.rejects(api.deviceAnswer({ ...scope, id: "old", decision: "task" }));
  await api.deviceAnswer({ ...scope, id: prompt.id, decision: "once" });
  const sessionId = session(await request);
  assert.notEqual(sessionId, view.sessionId);
  const swipe = {
    name: "device_act",
    args: { sessionId, operation: { action: "swipe", x: 0, y: 1, toX: 0, toY: 0, ms: 250 } },
  } as const;
  assert.equal((await call(swipe)).error, "changed");
  assert.equal((await call({ name: "device_screenshot", args: { sessionId } })).jpeg, "eA==");
  assert.equal((await call(swipe)).error, undefined);
  assert.ok(commands.at(-1)?.endsWith("swipe 0 1599 0 0 250"));
  assert.match(
    (await call({ name: "device_act", args: { sessionId, operation: { action: "tree" } } }))
      .untrusted,
    /预约/,
  );
  hub.revoke(taskId, turnId);
  assert.equal((await api.deviceSessions({ taskId }))[0]?.agent, false);
  await api.deviceAgent({ ...view, allow: true });
  const next = session(await call(open, "next"));
  assert.notEqual(next, sessionId);
  assert.equal((await call({ name: "device_close", args: { sessionId } })).error, "taken");
  assert.ok((await call({ name: "device_screenshot", args: { sessionId: next } }, "next")).jpeg);
});

test("取消同意或关掉设置时不启动虚拟机；按任务同意不会传给别的任务", async () => {
  const { api, hub, call, started, settings } = control();
  await api.deviceCheck({});
  const v = await api.deviceOpen({ taskId, deviceId });
  const waiting = call(open);
  const p = (await api.devicePending({ taskId })).prompt;
  assert.ok(p);
  hub.revoke(taskId, turnId);
  assert.equal((await waiting).error, "taken");
  await assert.rejects(api.deviceAnswer({ ...scope, id: p.id, decision: "once" }));
  await api.deviceAgent({ ...v, allow: true });
  assert.equal(
    (await hub.call({ ...scope, taskId: "other", device: open }, new AbortController().signal))
      .error,
    "denied",
  );
  settings.agent = false;
  assert.equal((await call(open)).error, "denied");
  assert.equal(started.length, 0);
});

test("接手时丢弃迟到的截图，拒绝同轮再次控制，旋转后不按旧坐标执行", async () => {
  const { api, call, tools, state } = control();
  await api.deviceCheck({});
  const v = await api.deviceOpen({ taskId, deviceId });
  await api.deviceAgent({ ...v, allow: true });
  const sessionId = session(await call(open));
  const shot = { name: "device_screenshot", args: { sessionId } } as const;
  await call(shot);
  state.image = png(1000, 400);
  assert.equal(
    (
      await call({
        name: "device_act",
        args: { sessionId, operation: { action: "tap", x: 0.3, y: 0.4 } },
      })
    ).error,
    "changed",
  );
  const pause = Promise.withResolvers<Buffer>();
  const entered = Promise.withResolvers<void>();
  tools.run = async () => {
    entered.resolve();
    return pause.promise;
  };
  const pending = call(shot);
  await entered.promise;
  assert.equal((await call(shot)).error, "limit");
  await api.deviceAgent({ ...v, allow: false });
  pause.resolve(png());
  const response = await pending;
  assert.equal(response.error, "taken");
  assert.equal(response.jpeg, undefined);
  assert.equal((await call(open)).error, "taken");
});

async function allowBackground(h: ReturnType<typeof control>, decision: "once" | "task") {
  const pending = h.call(open);
  await Promise.race([h.firstUpdate, pending]);
  const prompt = (await h.api.devicePending({ taskId })).prompt;
  assert.ok(prompt);
  await h.api.deviceAnswer({ ...scope, id: prompt.id, decision });
  return pending;
}

test("单独由 AI 开的画面随关闭命令放开，任务许可可复用，换任务后不保留", async () => {
  const h = control();
  const lease = session(await allowBackground(h, "task"));
  const release = (sessionId: string) => h.call({ name: "device_close", args: { sessionId } });
  assert.equal((await release(lease)).error, undefined);
  assert.deepEqual(await h.api.deviceSessions({ taskId }), []);
  const next = session(await h.call(open));
  assert.notEqual(next, lease);
  const [view] = await h.api.deviceSessions({ taskId });
  assert.ok(view);
  await h.api.deviceFrame(view);
  await release(next);
  assert.equal((await h.api.deviceSessions({ taskId })).length, 1);
  await h.api.deviceClose({ taskId, sessionId: view.sessionId, detach: true });
  const other = await h.api.deviceOpen({ taskId: "other", deviceId });
  assert.equal(other.agent, false);
  await h.api.deviceClose(other);
  const fresh = await h.api.deviceOpen({ taskId, deviceId });
  assert.equal(fresh.agent, false);
  assert.ok(!h.commands.some((s) => s.endsWith("kill")));
});

test("关面板仍可接手正在测试的模拟器，接手后本轮不能重开", async () => {
  const h = control();
  const lease = session(await allowBackground(h, "once"));
  const [view] = await h.api.deviceSessions({ taskId });
  assert.ok(view);
  await h.api.deviceFrame(view);
  await h.api.deviceClose({ ...view, detach: true });
  assert.ok((await h.call({ name: "device_screenshot", args: { sessionId: lease } })).jpeg);
  await h.api.deviceAgent({ ...view, allow: false });
  assert.deepEqual(await h.api.deviceSessions({ taskId }), []);
  assert.equal((await h.call(open)).error, "taken");
});

test("启动失败释放控制和占用，错误不泄露给工具", async () => {
  const h = control();
  h.state.list = "";
  h.tools.start = async () => {
    throw new Error("private");
  };
  const failed = await allowBackground(h, "task");
  assert.deepEqual(failed, { error: "failed", untrusted: "" });
  assert.deepEqual(await h.api.deviceSessions({ taskId }), []);
  assert.equal((await h.api.devicePending({ taskId })).prompt, undefined);
});

test("大清单只返回完整设备条目，未确认的真机、凭据和序列号不送给模型", async () => {
  const h = control();
  h.state.avds = `${Array.from({ length: 500 }, (_, i) => `Pixel_${i}`).join("\n")}\nghp_testtest\n`;
  h.state.list = "SERIAL123 device model:Phone transport_id:22";
  const { untrusted } = await h.call({ name: "device_list", args: {} });
  assert.ok(untrusted.length <= 20000);
  assert.doesNotMatch(untrusted, /SERIAL123|ghp_|Phone/);
  const devices = JSON.parse(untrusted);
  assert.ok(devices.length > 0 && devices.length < 500);
  assert.equal(devices[0].deviceId, "avd:Pixel_0");
});
