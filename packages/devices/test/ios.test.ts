import assert from "node:assert/strict";
import test from "node:test";
import { fake, png } from "./fake.ts";

const udid = "AAAA0000-AAAA-AAAA-AAAA-AAAA00000000";
const identifier = "com.apple.CoreSimulator.SimRuntime.iOS-26-0";
function apple(available = true) {
  const f = fake();
  const calls: string[] = [];
  const simctl = "/Applications/测试 工具/Xcode.app/Contents/Developer/usr/bin/simctl";
  Object.assign(f.tools, {
    platform: "darwin",
    adb: undefined,
    emulator: undefined,
    xcode: simctl,
  });
  f.tools.run = async (file, args, signal, input) => {
    signal.throwIfAborted();
    calls.push([file, ...args, input].filter(Boolean).join(" "));
    switch (args[0]) {
      case "list":
        return Buffer.from(
          JSON.stringify({
            runtimes: [
              { name: "iOS 26", identifier, isAvailable: available },
              { name: "tvOS", identifier: "tvOS", isAvailable: true },
            ],
            devices: {
              [identifier]: [
                { name: "iPhone", udid, state: "Booted", isAvailable: true },
                { name: "Offline", udid, isAvailable: false },
              ],
              tvOS: [{ name: "TV", udid, isAvailable: true }],
            },
          }),
        );
      case "-version":
        return Buffer.from("Xcode 26\nBuild version 1");
      case "help":
        return Buffer.from("ui pbcopy location push privacy");
      case "io":
        return png();
      default:
        return Buffer.alloc(0);
    }
  };
  return { ...f, calls };
}
test("非 Mac 不调用 simctl，Xcode 缺运行时会指出来，不创建虚拟机", async () => {
  const { api, calls, tools } = apple(false);
  tools.platform = "win32";
  assert.equal((await api.deviceCheck({})).devices.length, 0);
  assert.equal(calls.length, 0);
  tools.platform = "darwin";
  const check = await api.deviceCheck({});
  assert.equal(check.xcode, "Xcode 26");
  assert.deepEqual(check.problems, ["runtime"]);
  assert.equal(
    calls.some((s) => s.includes("boot")),
    false,
  );
});
test("只取可用 iOS，开机与截图按同一编号，改深浅和字号，不暴露未支持的触控", async () => {
  const { api, calls } = apple();
  const { devices } = await api.deviceCheck({});
  assert.equal(devices.length, 1);
  const v = await api.deviceOpen({ taskId: "t", deviceId: `ios:${udid}` });
  await api.deviceFrame(v);
  assert.ok(calls.at(-1)?.endsWith(`io ${udid} screenshot --type=png -`));
  assert.ok(!v.device.features.includes("tap"));
  await assert.rejects(
    api.deviceAct({ ...v, operation: { action: "tap", x: 0.1, y: 0.2 } }),
    /unsupported/,
  );
  await api.deviceAct({ ...v, operation: { action: "theme", dark: true } });
  assert.ok(calls.at(-1)?.endsWith(`${udid} appearance dark`));
  await api.deviceAct({ ...v, operation: { action: "font", large: true } });
  assert.ok(calls.at(-1)?.endsWith(`${udid} content_size extra-extra-large`));
  await api.deviceAct({ ...v, operation: { action: "location", latitude: 30, longitude: 120 } });
  assert.ok(calls.at(-1)?.endsWith(`${udid} set 30,120`));
  await api.deviceAct({
    ...v,
    operation: { action: "notify", app: "org.example.test", body: "预约" },
  });
  assert.match(calls.at(-2) ?? "", /get_app_container/);
  assert.ok(calls.at(-1)?.includes('org.example.test - {"aps":{"alert":{"body":"预约"}}}'));
  await assert.rejects(
    api.deviceAct({
      ...v,
      operation: {
        action: "permission",
        app: "com.apple.Preferences",
        grant: true,
        permission: "camera",
      },
    }),
  );
  await api.deviceClose(v);
  assert.equal(
    calls.some((s) => s.includes("shutdown") || s.includes(" booted ")),
    false,
  );
});
