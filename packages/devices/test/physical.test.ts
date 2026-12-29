import assert from "node:assert/strict";
import test from "node:test";
import { createDevices, type DeviceOptions } from "../src/index.ts";
import { fake } from "./fake.ts";

const scope = { taskId: "task", turnId: "turn" };
function phones(answer: "allow" | "view" | "cancel" = "allow") {
  const f = fake();
  f.tools.emulator = undefined;
  f.state.list =
    "A device usb:1 model:Pixel_8 transport_id:51\nB device usb:2 model:Pixel_8 transport_id:52\nC unauthorized usb:3 transport_id:53\n";
  const prompts: (string | undefined)[] = [];
  const opts: DeviceOptions = {
    ...f.options,
    thumbnail: () => "eA==",
    confirm: async (_d, _s, app) => {
      prompts.push(app);
      return answer;
    },
  };
  const hub = createDevices(opts);
  const api = hub.handlers;
  async function open() {
    const check = await api.deviceCheck({});
    const deviceId = check.devices[0]?.deviceId ?? "";
    return api.deviceOpen({ taskId: scope.taskId, deviceId });
  }
  const acquire = (deviceId: string) =>
    hub.call(
      { ...scope, device: { name: "device_open", args: { deviceId } } },
      new AbortController().signal,
    );
  const shot = (sessionId: string) =>
    hub.call(
      { ...scope, device: { name: "device_screenshot", args: { sessionId } } },
      new AbortController().signal,
    );
  return { ...f, hub, api, prompts, open, acquire, shot };
}
test("只有 adb 也可列真机，同型号不混淆，未授权或取消不读手机", async () => {
  const { api, commands, open, prompts, acquire } = phones("cancel");
  const { devices } = await api.deviceCheck({});
  const [a, b, c] = devices;
  assert.ok(a && b && c && a.physical && b.physical);
  assert.notEqual(a.deviceId, b.deviceId);
  assert.notEqual(a.name, b.name);
  assert.equal((await acquire(a.deviceId)).error, "denied");
  await assert.rejects(api.deviceOpen({ ...scope, deviceId: c.deviceId }), /device_debug/);
  assert.equal(prompts.length, 0);
  await assert.rejects(open(), /device_cancel/);
  assert.equal(prompts.length, 1);
  assert.ok(!commands.some((c) => c.includes("shell") || c.includes("exec-out")));
});
test("真机选择只看，不能输入、交给 AI 或关机", async () => {
  const { api, commands, open } = phones("view");
  const v = await open();
  assert.equal((await api.deviceFrame(v)).battery, 85);
  assert.ok(commands.some((c) => c === "adb -t 51 exec-out screencap -p"));
  await assert.rejects(
    api.deviceAct({ ...v, operation: { action: "tap", x: 0.5, y: 0.5 } }),
    /unsupported/,
  );
  await assert.rejects(api.deviceAgent({ ...v, allow: true }), /device_view/);
  await assert.rejects(api.deviceClose({ ...v, powerOff: true }), /unsupported/);
});
test("真机另问当前应用，切走、低电、拔线立即撤销，插回不恢复授权", async () => {
  const { api, open, prompts, acquire, shot, state, commands } = phones();
  const v = await open();
  await api.deviceFrame(v);
  assert.equal((await acquire(v.device.deviceId)).error, "denied");
  await api.deviceAgent({ ...v, allow: true });
  assert.deepEqual(prompts, [undefined, "com.example.test"]);
  const session = JSON.parse((await acquire(v.device.deviceId)).untrusted);
  assert.ok((await shot(session.sessionId)).jpeg);
  state.app = "another.app";
  assert.equal((await shot(session.sessionId)).error, "taken");
  await api.deviceAgent({ ...v, allow: true });
  const next = JSON.parse((await acquire(v.device.deviceId)).untrusted);
  state.battery = 20;
  await assert.rejects(api.deviceFrame(v), /device_low/);
  const count = commands.length;
  state.battery = 80;
  assert.equal((await shot(next.sessionId)).error, "taken");
  await assert.rejects(api.deviceFrame(v), /device_low/);
  await assert.rejects(
    api.deviceAct({ ...v, operation: { action: "key", key: "home" } }),
    /device_low/,
  );
  assert.equal(count, commands.length);
  await api.deviceClose(v);
  const fresh = await open();
  await api.deviceFrame(fresh);
  state.list = state.list.replace("transport_id:51", "transport_id:99");
  await assert.rejects(api.deviceFrame(fresh), /expired/);
  await api.deviceClose(fresh);
  const replacement = await open();
  assert.notEqual(replacement.device.deviceId, v.device.deviceId);
  assert.equal(replacement.agent, false);
});
test("确认框打开时关面板或切模式，迟到的同意不会连接", async () => {
  const f = fake();
  f.state.list = "A device model:Pixel transport_id:33";
  const p = Promise.withResolvers<"allow">();
  const hub = createDevices({ ...f.options, confirm: () => p.promise });
  const check = await hub.handlers.deviceCheck({});
  const deviceId = check.devices.find((v) => v.physical)?.deviceId ?? "";
  const ready = hub.handlers.deviceOpen({ taskId: "a", deviceId });
  hub.reset();
  p.resolve("allow");
  await assert.rejects(ready, /device_cancel/);
  assert.equal(
    f.commands.some((c) => c.includes("dumpsys")),
    false,
  );
});
