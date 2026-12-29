import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  credential,
  type DeviceAction,
  type DeviceCheck,
  type DeviceInfo,
  ServiceError,
} from "@olivercode/contracts";
import type { Connection, Size, Target } from "./host.ts";
import { type Tools, version } from "./tools.ts";

type Row = { serial: string; transport: string; state: string; model?: string };
type Adb = (args: string[], signal: AbortSignal, stdin?: string) => Promise<Buffer>;
const firstLine = (b: Buffer) => b.toString().trim().split(/\r?\n/)[0]?.trim();
export function rows(data: string) {
  const found: Row[] = [];
  for (const line of data.split(/\r?\n/)) {
    const match = line.match(/^(\S+)\s+(device|offline|unauthorized)\b/);
    const transport = /\btransport_id:(\d+)/.exec(line)?.[1];
    if (match?.[1] && match[2] && transport)
      found.push({
        serial: match[1],
        state: match[2],
        transport,
        model: /\bmodel:(\S+)/.exec(line)?.[1],
      });
  }
  return found;
}
async function running(adb: Adb, list: Row[], signal: AbortSignal) {
  const result = new Map<string, Row>();
  for (const row of list) {
    if (row.state !== "device" || !/^emulator-\d+$/.test(row.serial)) continue;
    const name = await adb(["-s", row.serial, "emu", "avd", "name"], signal).then(
      firstLine,
      () => undefined,
    );
    if (name && /^[\w.-]+$/.test(name)) result.set(name, row);
  }
  return result;
}

export async function android(tools: Tools, check: DeviceCheck, signal: AbortSignal) {
  const { adb: file, emulator } = tools;
  const targets: Target[] = [];
  const names = new Set<string>();
  if (emulator) {
    const avds = await tools.run(emulator, ["-list-avds"], signal).catch(() => undefined);
    if (avds) {
      check.emulator = (await version(emulator)) ?? "Android Emulator";
      for (const name of avds.toString().split(/\r?\n/))
        if (/^[\w.-]+$/.test(name)) names.add(name);
      const accel = await tools.run(emulator, ["-accel-check"], signal).catch(() => undefined);
      check.acceleration = accel
        ? /(?:^|\n)\s*0\s*(?:\r?\n|$)|is installed and usable/i.test(accel.toString())
          ? "available"
          : "missing"
        : "unknown";
    } else check.problems.push("emulator");
  }
  if (!file) return targets;
  const adb: Adb = (args, s, input) => tools.run(file, args, s, input);
  const list = await adb(["devices", "-l"], signal).then(
    (b) => rows(b.toString()),
    () => undefined,
  );
  if (!list) {
    check.problems.push("adb");
    return targets;
  }
  check.adb =
    (await version(file)) ?? (await adb(["version"], signal).then(firstLine, () => "adb"));
  const booted = await running(adb, list, signal);
  for (const name of booted.keys()) names.add(name);
  for (const name of names) {
    const info: DeviceInfo = {
      deviceId: `avd:${name}`,
      name: name.replaceAll("_", " "),
      platform: "android",
      system: "Android",
      physical: false,
      transport: "virtual",
      state: booted.has(name) ? "running" : "off",
      features: [
        "tap",
        "swipe",
        "key",
        "input",
        "tree",
        "logs",
        "power",
        "rotate",
        "theme",
        "font",
        "permission",
        "location",
      ],
    };
    targets.push({
      info,
      async connect(gpu, s) {
        const find = async () =>
          (await running(adb, rows((await adb(["devices", "-l"], s)).toString()), s)).get(name);
        let row = await find();
        if (!row) {
          if (!emulator) throw new ServiceError("device_start");
          await tools.start(emulator, ["-avd", name, "-gpu", gpu]);
        }
        // An already booting AVD can go offline or acquire a different serial.
        const until = Date.now() + 180_000;
        while (Date.now() < until) {
          s.throwIfAborted();
          if (row) {
            const boot = await adb(
              ["-t", row.transport, "shell", "getprop", "sys.boot_completed"],
              s,
            ).then(firstLine, () => undefined);
            if (boot === "1") return connectAndroid(adb, row, info, s);
          }
          await sleep(1000, undefined, { signal: s });
          row = await find();
        }
        throw new ServiceError("device_start");
      },
    });
  }
  for (const row of list) {
    if (/^emulator-\d+$/.test(row.serial)) continue;
    const suffix = createHash("sha256")
      .update(JSON.stringify([row.serial, row.transport]))
      .digest("hex")
      .slice(0, 16);
    const info: DeviceInfo = {
      deviceId: `phone:${suffix}`,
      name: `${row.model?.replaceAll("_", " ") || "Android"} · ${suffix.slice(-4)}`,
      physical: true,
      platform: "android",
      system: "Android",
      transport:
        row.serial.includes(":") || row.serial.includes("._adb-tls-connect.") ? "wireless" : "usb",
      state:
        row.state === "device"
          ? "running"
          : row.state === "unauthorized"
            ? "unauthorized"
            : "offline",
      features: ["tap", "swipe", "key", "input", "tree", "logs"],
    };
    targets.push({ info, connect: (_gpu, s) => connectAndroid(adb, row, info, s) });
  }
  return targets;
}

const keyCode = {
  back: 4,
  home: 3,
  recent: 187,
  enter: 66,
  delete: 67,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  tab: 61,
};
const permissions = {
  camera: "CAMERA",
  location: "ACCESS_COARSE_LOCATION",
  microphone: "RECORD_AUDIO",
};
const pixel = (unit: number, size: number) => String(Math.round(unit * (size - 1)));
export function pointer(op: Extract<DeviceAction, { action: "tap" | "swipe" }>, size?: Size) {
  if (!size) throw new ServiceError("device_picture");
  const args = ["input", op.action, pixel(op.x, size.width), pixel(op.y, size.height)];
  if (op.action === "swipe")
    args.push(pixel(op.toX, size.width), pixel(op.toY, size.height), String(op.ms));
  return args;
}
export function inputScript(value: string) {
  // adb shell joins arguments using spaces. Send only quoted data on stdin
  // and split literal %s, which Android's text command interprets as a space.
  if (!/^[\x20-\x7e]+$/.test(value)) throw new ServiceError("device_keyboard");
  return `${value
    .split(/(?<=%)(?=s| )/)
    .map((s) => `input text '${s.replaceAll(" ", "%s").replaceAll("'", "'\\''")}'`)
    .join(" && ")}\n`;
}

export function labels(xml: string) {
  const out: string[] = [];
  for (const [node] of xml.matchAll(/<node\b[^>]+>/g)) {
    const attr = (key: string) => new RegExp(`\\s${key}="([^"]*)"`).exec(node)?.[1] ?? "";
    const label =
      attr("password") === "true"
        ? "[密码]"
        : [attr("content-desc"), attr("text"), attr("resource-id")].filter(Boolean).join(" · ");
    if (label || attr("clickable") === "true")
      out.push([attr("class").split(".").at(-1), label, attr("bounds")].join(" "));
  }
  if (!out.length && !xml.includes("<hierarchy")) throw new ServiceError("device_tree");
  return out.join("\n").replace(new RegExp(credential, "g"), "[已隐藏]");
}

async function connectAndroid(
  adb: Adb,
  row: Row,
  info: DeviceInfo,
  signal: AbortSignal,
): Promise<Connection> {
  const run = (args: string[], s: AbortSignal, stdin?: string) =>
    adb(["-t", row.transport, ...args], s, stdin);
  const shell = async (args: string[], s: AbortSignal) =>
    (await run(["shell", ...args], s)).toString().trim();
  const verify = async (s: AbortSignal) => {
    const current = rows((await adb(["devices", "-l"], s)).toString()).find(
      (r) => r.transport === row.transport,
    );
    if (!current || current.serial !== row.serial || current.state !== "device")
      throw new ServiceError("device_expired");
  };
  const battery = async (s: AbortSignal) => {
    await verify(s);
    const status = await shell(["dumpsys", "battery"], s);
    const level = Number(/\blevel:\s*(\d+)/.exec(status)?.[1]);
    const scale = Number(/\bscale:\s*(\d+)/.exec(status)?.[1] ?? 100);
    if (!Number.isFinite(level) || !scale || level > scale)
      throw new ServiceError("device_battery");
    const percent = Math.floor((100 * level) / scale);
    if (percent <= 20) throw new ServiceError("device_low");
    return percent;
  };
  const foreground = async (s: AbortSignal) => {
    for (const section of ["windows", "displays"]) {
      const focus = await shell(["dumpsys", "window", section], s);
      const app = /mCurrentFocus=.*\s([A-Za-z][\w.]*)\//.exec(focus)?.[1];
      if (app) return app;
    }
    throw new ServiceError("device_app");
  };
  const consoleCommand = async (args: string[], s: AbortSignal) => {
    await verify(s);
    const avd = await adb(["-s", row.serial, "emu", "avd", "name"], s);
    if (`avd:${firstLine(avd)}` !== info.deviceId) throw new ServiceError("device_expired");
    const result = await adb(["-s", row.serial, "emu", ...args], s);
    if (/^KO/m.test(result.toString())) throw new ServiceError("device_command");
  };
  if (info.physical) await battery(signal);
  const release = await shell(["getprop", "ro.build.version.release"], signal);
  if (release) info.system = `Android ${release}`;
  const states = info.physical
    ? ""
    : await shell(["cmd", "device_state", "print-states"], signal).catch(() => "");
  const find = (name: string) =>
    new RegExp(`identifier=(\\d+)[^\\n}]*name="?(?:${name})\\b`, "i").exec(states)?.[1];
  const folded = find("CLOSED|FOLDED"),
    open = find("OPEN|UNFOLDED");
  if (folded && open && !info.features.includes("fold")) info.features.push("fold");
  return {
    async screenshot(s) {
      if (!info.physical) await verify(s);
      return run(["exec-out", "screencap", "-p"], s);
    },
    ...(info.physical
      ? { battery, foreground }
      : { powerOff: (s: AbortSignal) => consoleCommand(["kill"], s) }),
    async act(op, size, s) {
      if (!info.physical) await verify(s);
      switch (op.action) {
        case "tap":
        case "swipe":
          await shell(pointer(op, size), s);
          break;
        case "key":
          await shell(["input", "keyevent", String(keyCode[op.key])], s);
          break;
        case "input":
          await run(["shell", "-T", "sh"], s, inputScript(op.text));
          break;
        case "tree":
          return labels(
            (await run(["shell", "-tt", "uiautomator", "dump", "/dev/tty"], s)).toString(),
          );
        case "logs": {
          const app = await foreground(s);
          const pid = app ? (await shell(["pidof", "-s", app], s)).trim() : "";
          if (!/^\d+$/.test(pid)) throw new ServiceError("device_app");
          return (await shell(["logcat", "-d", "-t", "100", `--pid=${pid}`, "*:W"], s)).replace(
            new RegExp(credential, "g"),
            "[已隐藏]",
          );
        }
        case "rotate":
          await shell(["wm", "user-rotation", "lock", String(op.rotation)], s);
          break;
        case "fold": {
          const state = op.folded ? folded : open;
          if (!state) throw new ServiceError("device_unsupported");
          await shell(["cmd", "device_state", "state", state], s);
          break;
        }
        case "theme":
          await shell(["cmd", "uimode", "night", op.dark ? "yes" : "no"], s);
          break;
        case "font":
          await shell(["settings", "put", "system", "font_scale", op.large ? "1.3" : "1.0"], s);
          break;
        case "location":
          await consoleCommand(["geo", "fix", String(op.longitude), String(op.latitude)], s);
          break;
        case "permission":
          await shell(
            [
              "pm",
              op.grant ? "grant" : "revoke",
              op.app,
              `android.permission.${permissions[op.permission]}`,
            ],
            s,
          );
          break;
        default:
          throw new ServiceError("device_unsupported");
      }
    },
  };
}
