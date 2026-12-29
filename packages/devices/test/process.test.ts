import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeviceFrame, DeviceSettings } from "@olivercode/contracts";
import { createDevices, discover } from "../src/index.ts";
import { findTools, type Tools } from "../src/tools.ts";
import { png } from "./fake.ts";

test("用独立假进程走完整的工具管道，PNG 分块、标准输入和退出码都经过 execFile", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc 手机 "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "tools.cjs");
  const frame = png(1, 1);
  const udid = "11111111-0000-0000-0000-111111111111";
  const runtime = "com.apple.CoreSimulator.SimRuntime.iOS-26-0";
  const ios = {
    runtimes: [{ identifier: runtime, name: "iOS 26", isAvailable: true }],
    devices: {
      [runtime]: [{ name: "Phone", udid, isAvailable: true, state: "Booted" }],
    },
  };
  await writeFile(
    file,
    `
    const fs = require('node:fs');
    const [tool,...args] = process.argv.slice(2);
    const cmd = args.join(" ");
    if(process.env.ADB_SERVER_SOCKET || process.env.OC_TEST_MARKER) process.exit(2);
    if(cmd === "-list-avds") console.log("Pixel");
    else if(cmd === "-accel-check") console.log("accel:\\n0\\nusable");
    else if(cmd === "version") console.log("Android Debug Bridge 1");
    else if(cmd === "devices -l") console.log("emulator-5554 device transport_id:3");
    else if(cmd === "-s emulator-5554 emu avd name") console.log("Pixel\\r\\nOK");
    else if(cmd === "-t 3 shell getprop sys.boot_completed") console.log("1");
    else if(cmd === "-t 3 shell getprop ro.build.version.release") console.log("17");
    else if(cmd === "-t 3 shell -T sh") fs.writeFileSync("input",fs.readFileSync(0));
    else if(cmd === "list --json") console.log(${JSON.stringify(JSON.stringify(ios))});
    else if(cmd === "-version") console.log("Xcode 26");
    else if(cmd === "help") console.log("ui location push");
    else if(cmd === "ui ${udid} appearance dark") fs.writeFileSync("appearance","dark");
    else if(cmd === "-t 3 exec-out screencap -p" || cmd === "io ${udid} screenshot --type=png -"){
      const png = Buffer.from("${frame.toString("base64")}","base64");
      process.stdout.write(png.subarray(0,11));
      setImmediate(()=>process.stdout.write(png.subarray(11)));
    } else if(cmd !== "bootstatus ${udid} -b") process.exit(1);
  `,
  );
  const runner = await findTools(
    {
      PATH: "",
      ANDROID_HOME: dir,
      SystemRoot: process.env.SystemRoot,
      ADB_SERVER_SOCKET: "test",
      OC_TEST_MARKER: "test",
    },
    "linux",
    dir,
  );
  const tools: Tools = {
    ...runner,
    platform: "darwin",
    adb: join(dir, "adb"),
    emulator: join(dir, "emulator"),
    xcode: join(dir, "simctl"),
    run: (tool, args, signal, input) =>
      runner.run(process.execPath, [file, tool, ...args], signal, input),
    start: async () => assert.fail("must reuse running AVD"),
  };
  const hub = createDevices({
    settings: () => DeviceSettings.parse({}),
    notify: () => {},
    inspect: (signal) => discover(tools, signal),
  });
  t.after(() => hub.reset());
  const api = hub.handlers;
  const check = await api.deviceCheck({});
  assert.deepEqual(
    check.devices.map((d) => d.state),
    ["running", "running"],
  );
  const taskId = "test";
  const a = await api.deviceOpen({ taskId, deviceId: "avd:Pixel" });
  const b = await api.deviceOpen({ taskId, deviceId: `ios:${udid}` });
  for (const view of [a, b]) {
    const current = DeviceFrame.parse(await api.deviceFrame(view));
    assert.deepEqual(Buffer.from(current.png, "base64"), frame);
  }
  await api.deviceAct({ ...a, operation: { action: "input", text: "Hello 32" } });
  assert.equal(await readFile(join(dir, "input"), "utf8"), "input text 'Hello%s32'\n");
  await api.deviceAct({ ...b, operation: { action: "theme", dark: true } });
  assert.equal(await readFile(join(dir, "appearance"), "utf8"), "dark");
  await assert.rejects(
    api.deviceAct({ ...b, operation: { action: "location", latitude: 1, longitude: 2 } }),
    /device_command/,
  );
});
