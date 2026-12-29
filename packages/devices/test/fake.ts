import { DeviceSettings } from "@olivercode/contracts";
import { createDevices, discover } from "../src/index.ts";
import type { Tools } from "../src/tools.ts";
export function png(width = 900, height = 1600) {
  const b = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}
export function fake() {
  const commands: string[] = [];
  const started: string[][] = [];
  const settings = DeviceSettings.parse({});
  const state = {
    avds: "Pixel_10\nPixel_Fold\n",
    list: "emulator-5556 device product:test model:Pixel transport_id:12\n",
    image: png(),
    battery: 85,
    app: "com.example.test",
  };
  const tools: Tools = {
    platform: "win32",
    sdk: "C:\\安卓 工具",
    adb: "adb",
    emulator: "emulator",
    tools: false,
    async run(file, args, signal, stdin) {
      signal.throwIfAborted();
      const line = args.join(" ");
      commands.push([file, line, stdin].filter(Boolean).join(" "));
      const reply = () => {
        if (line === "-list-avds") return state.avds;
        if (line === "-accel-check") return "accel:\r\n0\r\nWHPX is installed and usable.\r\n";
        if (line === "devices -l") return state.list;
        if (line === "version") return "Android Debug Bridge version 1.0.41";
        if (line.endsWith("avd name"))
          return `${line.includes("5556") ? "Pixel_10" : "Pixel_Fold"}\r\nOK\r\n`;
        if (line.endsWith("sys.boot_completed")) return "1";
        if (line.endsWith("ro.build.version.release")) return "17";
        if (line.endsWith("print-states"))
          return 'DeviceState{identifier=0, name="CLOSED"}\nDeviceState{identifier=3, name="OPEN"}';
        if (line.endsWith("dumpsys battery")) return `level: ${state.battery}\nscale: 100`;
        if (line.endsWith("window windows"))
          return `mCurrentFocus=Window{aa u0 ${state.app}/.Main}`;
        if (line.includes("pidof")) return "513";
        if (line.includes("logcat")) return "Unexpected token\nBearer abcdefghijklmnopqrstuvwxyz";
        if (line.includes("uiautomator"))
          return '<hierarchy><node text="预约" bounds="[0,0][50,50]"/><node text="不可显示" password="true"/></hierarchy>';
        return "";
      };
      if (line.endsWith("screencap -p")) return state.image;
      return Buffer.from(reply());
    },
    async start(file, args) {
      started.push([file, ...args]);
      state.list += "emulator-5590 device model:Pixel transport_id:42\n";
    },
  };
  const options = {
    settings: () => settings,
    notify: (_id: string) => {},
    inspect: (s: AbortSignal) => discover(tools, s),
  };
  const hub = createDevices(options);
  return { tools, commands, state, started, settings, options, hub, api: hub.handlers };
}
