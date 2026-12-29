import { dirname, join } from "node:path";
import { type DeviceCheck, type DeviceInfo, ServiceError } from "@olivercode/contracts";
import type { Target } from "./host.ts";
import type { Tools } from "./tools.ts";

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export async function ios(
  tools: Tools,
  check: DeviceCheck,
  signal: AbortSignal,
): Promise<Target[]> {
  const simctl = tools.xcode;
  if (!simctl || tools.platform !== "darwin") return [];
  const developer = dirname(dirname(dirname(simctl)));
  const run = (args: string[], s: AbortSignal, stdin?: string) => tools.run(simctl, args, s, stdin);
  const result: unknown = await run(["list", "--json"], signal)
    .then((bytes) => JSON.parse(bytes.toString()))
    .catch(() => undefined);
  if (!record(result) || !Array.isArray(result.runtimes) || !record(result.devices)) {
    check.problems.push("xcode");
    return [];
  }
  check.xcode = await tools.run(join(dirname(simctl), "xcodebuild"), ["-version"], signal).then(
    (b) => b.toString().trim().split("\n")[0] || "Xcode",
    () => "Xcode",
  );
  const targets: Target[] = [];
  const help = await run(["help"], signal).then(
    (b) => b.toString(),
    () => "",
  );
  for (const runtime of result.runtimes) {
    if (
      !record(runtime) ||
      typeof runtime.identifier !== "string" ||
      !runtime.identifier.includes(".SimRuntime.iOS-") ||
      runtime.isAvailable !== true ||
      typeof runtime.name !== "string"
    )
      continue;
    check.runtimes.push(runtime.name);
    const items = result.devices[runtime.identifier];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (
        !record(item) ||
        typeof item.name !== "string" ||
        typeof item.udid !== "string" ||
        item.isAvailable !== true ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.udid)
      )
        continue;
      const id = item.udid;
      const features: DeviceInfo["features"] = ["power", "simulator"];
      const supports = (name: string) => new RegExp(`\\b${name}\\b`).test(help);
      if (supports("ui")) features.push("theme", "font");
      if (supports("location")) features.push("location");
      if (supports("privacy")) features.push("permission");
      if (supports("push")) features.push("notify");
      if (supports("pbcopy")) features.push("paste");
      const info: DeviceInfo = {
        deviceId: `ios:${id}`,
        name: item.name,
        platform: "ios",
        system: runtime.name,
        physical: false,
        transport: "virtual",
        state: item.state === "Booted" ? "running" : "off",
        features,
      };
      targets.push({
        info,
        async connect(_gpu, s) {
          // bootstatus -b is idempotent, including when Xcode started this device
          // between discovery and opening. Never use the ambiguous 'booted' target.
          await run(["bootstatus", id, "-b"], s);
          return {
            screenshot: (signal) => run(["io", id, "screenshot", "--type=png", "-"], signal),
            async powerOff(signal) {
              await run(["shutdown", id], signal);
            },
            async act(op, _size, signal) {
              if (op.action === "permission" || op.action === "notify") {
                // Only an installed app chosen by bundle ID, never the whole simulator.
                if (/^com\.apple\./i.test(op.app)) throw new ServiceError("device_app");
                await run(["get_app_container", id, op.app, "app"], signal);
              }
              switch (op.action) {
                case "theme":
                  await run(["ui", id, "appearance", op.dark ? "dark" : "light"], signal);
                  break;
                case "font":
                  await run(
                    ["ui", id, "content_size", op.large ? "extra-extra-large" : "large"],
                    signal,
                  );
                  break;
                case "location":
                  await run(["location", id, "set", `${op.latitude},${op.longitude}`], signal);
                  break;
                case "permission":
                  await run(
                    ["privacy", id, op.grant ? "grant" : "revoke", op.permission, op.app],
                    signal,
                  );
                  break;
                case "notify":
                  await run(
                    ["push", id, op.app, "-"],
                    signal,
                    JSON.stringify({ aps: { alert: { body: op.body } } }),
                  );
                  break;
                case "paste":
                  await run(["pbcopy", id], signal, op.text);
                  break;
                case "simulator":
                  await tools.run(
                    "/usr/bin/open",
                    [
                      "-a",
                      join(developer, "Applications", "Simulator.app"),
                      "--args",
                      "-CurrentDeviceUDID",
                      id,
                    ],
                    signal,
                  );
                  break;
                default:
                  throw new ServiceError("device_unsupported");
              }
            },
          };
        },
      });
    }
  }
  if (!check.runtimes.length) check.problems.push("runtime");
  return targets;
}
