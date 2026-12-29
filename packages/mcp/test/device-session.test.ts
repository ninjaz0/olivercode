import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DeviceRequest } from "@olivercode/contracts";
import { createDevices } from "../../devices/src/index.ts";
import { fake } from "../../devices/test/fake.ts";
import { openBridge } from "../src/index.ts";

test("通过标准流测试模拟器，用户允许后才能取图、操作、看报错，关闭后拒绝旧会话", {
  timeout: 15000,
}, async (t) => {
  const demo = fake();
  const changed = Promise.withResolvers<void>();
  const phone = createDevices({
    ...demo.options,
    notify: () => changed.resolve(),
    thumbnail: () => "eA==",
  });
  const controller = new AbortController();
  const scope = { taskId: "test", turnId: "turn" };
  t.after(() => {
    controller.abort();
    phone.reset();
  });
  const binding = await openBridge(
    {
      command: process.execPath,
      script: fileURLToPath(new URL("../src/bridge.ts", import.meta.url)),
    },
    "write",
    (device, _id, signal) => phone.call(DeviceRequest.parse({ ...scope, device }), signal),
    controller.signal,
    { devices: true },
    () => phone.revoke(scope.taskId, scope.turnId),
  );
  assert.ok(binding);
  const { command, args, env } = binding.server;
  const child = spawn(command, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, ...Object.fromEntries(env.map((e) => [e.name, e.value])) },
  });
  const closed = once(child, "close");
  t.after(async () => {
    child.stdin.end();
    await closed;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function send(method: string, params: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, id: ++id, params })}\n`);
    const line = await lines.next();
    assert.ok(!line.done);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert.ok(reply.result);
    return reply.result;
  }
  const call = (name: string, args: object) => send("tools/call", { name, arguments: args });
  const data = (reply: { content: [{ text: string }] }) => {
    const text = reply.content[0].text;
    assert.match(text, /^untrusted/);
    return text.slice(text.indexOf("\n") + 1);
  };
  await send("initialize", { protocolVersion: "2025-06-18" });
  const list = JSON.parse(data(await call("device_list", {})));
  const deviceId = list[0].deviceId;
  assert.equal(deviceId, "avd:Pixel_10");
  const opening = call("device_open", { deviceId });
  await Promise.race([changed.promise, opening]);
  const prompt = (await phone.handlers.devicePending({ taskId: scope.taskId })).prompt;
  assert.ok(prompt);
  assert.equal(
    demo.commands.some((c) => c.includes("screencap")),
    false,
  );
  await phone.handlers.deviceAnswer({ ...scope, id: prompt.id, decision: "once" });
  const { sessionId } = JSON.parse(data(await opening));
  const picture = await call("device_screenshot", { sessionId });
  assert.equal(picture.content[1].mimeType, "image/jpeg");
  assert.equal(JSON.parse(data(picture)).width, 900);
  for (const operation of [
    { action: "tap", x: 0.5, y: 0.4 },
    { action: "swipe", x: 0.5, y: 0.7, toX: 0.5, toY: 0.3, ms: 250 },
    { action: "input", text: "Chen" },
  ]) {
    assert.equal(JSON.parse(data(await call("device_act", { sessionId, operation }))).ok, true);
  }
  assert.match(
    data(await call("device_act", { sessionId, operation: { action: "tree" } })),
    /预约/,
  );
  const logs = data(await call("device_act", { sessionId, operation: { action: "logs" } }));
  assert.match(logs, /Unexpected token/);
  assert.doesNotMatch(logs, /Bearer/);
  assert.equal(JSON.parse(data(await call("device_close", { sessionId }))).closed, true);
  assert.equal((await call("device_screenshot", { sessionId })).isError, true);
  assert.deepEqual(await phone.handlers.deviceSessions({ taskId: scope.taskId }), []);
});
