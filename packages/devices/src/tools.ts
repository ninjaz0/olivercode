import { execFile, spawn } from "node:child_process";
import { access, constants, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { ServiceError } from "@olivercode/contracts";

export interface Tools {
  platform: NodeJS.Platform;
  sdk: string;
  adb?: string;
  emulator?: string;
  tools: boolean;
  xcode?: string;
  run(file: string, args: string[], signal: AbortSignal, stdin?: string): Promise<Buffer>;
  start(file: string, args: string[]): Promise<void>;
}

async function executable(path: string) {
  if (!isAbsolute(path)) return;
  try {
    await access(path, constants.X_OK);
    return path;
  } catch {
    return;
  }
}
async function first(paths: string[]) {
  for (const path of paths) if (await executable(path)) return path;
}
export async function findTools(
  env = process.env,
  platform = process.platform,
  home = homedir(),
): Promise<Tools> {
  const win = platform === "win32";
  const name = (base: string) => (win ? `${base}.exe` : base);
  const standard = win
    ? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Android", "Sdk")
    : platform === "darwin"
      ? join(home, "Library", "Android", "sdk")
      : join(home, "Android", "Sdk");
  const roots = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, standard].filter(
    (s): s is string => !!s && isAbsolute(s),
  );
  const path = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const locate = (folder: string, binary: string) =>
    first([
      ...roots.map((p) => join(p, folder, name(binary))),
      ...path.map((p) => join(p, name(binary))),
    ]);
  const adb = await locate("platform-tools", "adb");
  const emulator = await locate("emulator", "emulator");
  const sdk = emulator
    ? dirname(dirname(emulator))
    : adb && dirname(adb).endsWith("platform-tools")
      ? dirname(dirname(adb))
      : (roots[0] ?? standard);
  const versions = await readdir(join(sdk, "cmdline-tools")).catch(() => []);
  const tools = !!(await first(
    versions.map((v) =>
      join(sdk, "cmdline-tools", v, "bin", win ? "sdkmanager.bat" : "sdkmanager"),
    ),
  ));
  const xcode =
    platform === "darwin"
      ? await first([
          ...(env.DEVELOPER_DIR ? [join(env.DEVELOPER_DIR, "usr/bin/simctl")] : []),
          "/var/db/xcode_select_link/usr/bin/simctl",
          "/Applications/Xcode.app/Contents/Developer/usr/bin/simctl",
        ])
      : undefined;
  // Always use the selected local SDK. Do not inherit a remote adb server,
  // shell startup hooks, a project working directory or AI credentials.
  const childEnv: NodeJS.ProcessEnv = {};
  for (const key of [
    "HOME",
    "USER",
    "PATH",
    "USERPROFILE",
    "SystemRoot",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "ANDROID_AVD_HOME",
    "ANDROID_USER_HOME",
    "ANDROID_EMULATOR_HOME",
    "DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
  ])
    if (env[key]) childEnv[key] = env[key];
  childEnv.ANDROID_HOME = sdk;
  if (xcode) childEnv.DEVELOPER_DIR = dirname(dirname(dirname(xcode)));
  const options = { cwd: home, env: childEnv, windowsHide: true, shell: false as const };
  return {
    sdk,
    adb,
    emulator,
    tools,
    xcode,
    platform,
    run(file, args, signal, stdin) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const child = execFile(
          file,
          args,
          {
            ...options,
            signal,
            encoding: "buffer",
            timeout: args[0] === "bootstatus" ? 180_000 : 20000,
            maxBuffer: 24 * 1024 * 1024,
          },
          (error, data, stderr) => {
            // A failed acceleration check can still return a complete diagnostic.
            if (
              args[0] === "-accel-check" &&
              !signal.aborted &&
              /^accel:\s*\d+/m.test(data.toString())
            )
              resolve(data);
            else if (error) reject(new ServiceError("device_command"));
            else resolve(args[0] === "help" ? Buffer.concat([data, stderr]) : data);
          },
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end(stdin);
      });
    },
    async start(file, args) {
      // The emulator belongs to the user. Closing the view must leave it running.
      const child = spawn(file, args, { ...options, detached: true, stdio: "ignore" });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", () => reject(new ServiceError("device_start")));
      });
      child.unref();
    },
  };
}
export async function version(file: string, folder = dirname(file)) {
  const data = await readFile(join(folder, "source.properties"), "utf8").catch(() => "");
  return data.match(/^Pkg\.Revision\s*=\s*([^\s]+)/m)?.[1];
}
