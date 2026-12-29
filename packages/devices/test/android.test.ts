import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeviceAction, DeviceCheck, DeviceFrame } from "@olivercode/contracts";
import { inputScript } from "../src/android.ts";
import { findTools } from "../src/tools.ts";
import { fake, png } from "./fake.ts";

test("按绝对目录找 SDK，支持中文、空格和 Windows 后缀，不运行发现的程序", async (t) => {
  const sdk = await mkdtemp(join(tmpdir(), "测试 SDK "));
  t.after(() => rm(sdk, { recursive: true, force: true }));
  await mkdir(join(sdk, "platform-tools"));
  const adb = join(sdk, "platform-tools", "adb.exe");
  await writeFile(adb, "", { mode: 0o755 });
  const tools = await findTools({ ANDROID_HOME: sdk, PATH: "." }, "win32", sdk);
  assert.equal(tools.adb, adb);
  assert.equal(tools.emulator, undefined);
});
test("只有 SDK 没有 AVD，不启动设备，不要求编码器或命令行工具", async () => {
  const { api, state, started } = fake();
  state.avds = "";
  state.list = "";
  const check = DeviceCheck.parse(await api.deviceCheck({}));
  assert.equal(check.devices.length, 0);
  assert.ok(check.adb);
  assert.equal(check.acceleration, "available");
  assert.equal(check.mac, false);
  assert.deepEqual(started, []);
});
test("复用已有虚拟机，按名称匹配启动后编号，旋转后用新画面尺寸，旧会话不能操作或关机", async () => {
  const { api, state, started, commands, settings } = fake();
  const result = await api.deviceCheck({});
  assert.equal(result.devices[0]?.state, "running");
  const open = (deviceId: string) => api.deviceOpen({ taskId: "a", deviceId });
  const a = await open("avd:Pixel_10");
  const ticket = { taskId: a.taskId, sessionId: a.sessionId };
  const frame = DeviceFrame.parse(await api.deviceFrame(ticket));
  assert.equal(frame.width, 900);
  assert.equal(started.length, 0);
  await assert.rejects(api.deviceFrame({ ...ticket, taskId: "b" }));
  await assert.rejects(api.deviceOpen({ deviceId: a.device.deviceId, taskId: "b" }), /device_busy/);
  await api.deviceAct({ ...ticket, operation: { action: "tap", x: 0.5, y: 1 } });
  assert.equal(commands.at(-1), "adb -t 12 shell input tap 450 1599");
  await api.deviceAct({ ...ticket, operation: { action: "rotate", rotation: 1 } });
  await assert.rejects(
    api.deviceAct({ ...ticket, operation: { action: "tap", x: 1, y: 0 } }),
    /device_picture/,
  );
  state.image = png(1600, 900);
  await api.deviceFrame(ticket);
  await api.deviceAct({
    ...ticket,
    operation: { action: "swipe", x: 1, y: 0.5, toX: 0, toY: 0, ms: 320 },
  });
  assert.equal(commands.at(-1), "adb -t 12 shell input swipe 1599 450 0 0 320");
  await api.deviceAct({ ...ticket, operation: { action: "fold", folded: false } });
  assert.ok(commands.at(-1)?.endsWith("device_state state 3"));
  settings.gpu = "software";
  const b = await open("avd:Pixel_Fold");
  await api.deviceFrame(b);
  assert.equal(commands.at(-1), "adb -t 42 exec-out screencap -p");
  assert.deepEqual(started, [["emulator", "-avd", "Pixel_Fold", "-gpu", "software"]]);
  assert.equal((await api.deviceSessions(ticket)).length, 2);
  await api.deviceClose(ticket);
  assert.equal(
    commands.some((s) => s.endsWith("kill")),
    false,
  );
  await open("avd:Pixel_10");
  await assert.rejects(api.deviceClose({ ...ticket, powerOff: true }), /device_expired/);
  assert.equal((await api.deviceSessions(ticket)).length, 2);
});
test("树隐藏密码，日志限当前应用并遮住凭据，文本不作为命令执行", async () => {
  const { api, commands } = fake();
  await api.deviceCheck({});
  const view = await api.deviceOpen({ taskId: "a", deviceId: "avd:Pixel_10" });
  const tree = await api.deviceAct({ ...view, operation: { action: "tree" } });
  assert.match(tree.text ?? "", /预约/);
  assert.doesNotMatch(tree.text ?? "", /不可显示/);
  const logs = await api.deviceAct({ ...view, operation: { action: "logs" } });
  assert.match(logs.text ?? "", /Unexpected token/);
  assert.doesNotMatch(logs.text ?? "", /Bearer/);
  assert.match(commands.at(-1) ?? "", /--pid=513/);
  assert.equal(inputScript("A '$(test) %s"), "input text 'A%s'\\''$(test)%s%' && input text 's'\n");
  assert.throws(() => inputScript("测试"), /device_keyboard/);
  assert.equal(
    DeviceAction.safeParse({
      action: "permission",
      app: "com.test;cmd",
      permission: "camera",
      grant: true,
    }).success,
    false,
  );
  assert.equal(DeviceAction.safeParse({ action: "tap", x: 1.1, y: 0 }).success, false);
});
test("不显示半帧，重试后恢复，任务清掉立刻停止", async () => {
  const { api, state, hub } = fake();
  await api.deviceCheck({});
  const view = await api.deviceOpen({ taskId: "a", deviceId: "avd:Pixel_10" });
  state.image = Buffer.alloc(14);
  await assert.rejects(api.deviceFrame(view), /device_picture/);
  state.image = png();
  assert.equal((await api.deviceFrame(view)).height, 1600);
  hub.reset("a");
  await assert.rejects(api.deviceFrame(view), /device_expired/);
});
