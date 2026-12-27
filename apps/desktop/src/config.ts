import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

export const Runtime = z.strictObject({
  dataDir: z.string().refine(isAbsolute),
  gitPath: z.string().refine(isAbsolute),
  adapter: z.strictObject({
    id: z.literal("test"),
    executable: z.string().refine(isAbsolute),
    script: z.string().refine(isAbsolute),
  }),
});
export type Runtime = z.infer<typeof Runtime>;

export function devDirectory(codeDir: string, profile = process.env.OLIVERCODE_DEV_PROFILE) {
  const hash = createHash("sha256").update(codeDir).digest("hex").slice(0, 16);
  const name = profile ?? hash;
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(name)) throw new Error("invalid_profile");
  const base = realpathSync(tmpdir());
  const path = join(base, `olivercode-dev-${name}`);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    realpathSync(path) !== path ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  )
    throw new Error("unsafe_profile");
  return path;
}

function executable(path: string) {
  if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error("invalid_executable");
  accessSync(path, constants.X_OK);
  return realpathSync(path);
}
function systemGit() {
  if (process.env.OLIVERCODE_GIT) return executable(process.env.OLIVERCODE_GIT);
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    try {
      return executable(join(folder, name));
    } catch {
      /* next PATH entry */
    }
  }
  throw new Error("git_missing");
}

// Supplied by the host, never by settings, a project or an IPC message from the page.
export function runtime(dataDir: string, codeDir: string): Runtime {
  const script = resolve(codeDir, "fake.mjs");
  if (dirname(script) !== codeDir || !statSync(script).isFile()) throw new Error("missing_adapter");
  return Runtime.parse({
    dataDir,
    gitPath: systemGit(),
    adapter: {
      id: "test",
      executable: executable(process.env.OLIVERCODE_ADAPTER_NODE ?? process.execPath),
      script,
    },
  });
}

export function childEnvironment(dir: string) {
  const env: Record<string, string> = { HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir };
  for (const key of [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    // Linux only. Electron cannot open a window without them.
    "DISPLAY",
    "XAUTHORITY",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

// Keep engine and adapter policy independent. Never forward the entire host
// environment or real user directories to the development adapter.
export function engineEnvironment(dataDir: string) {
  return childEnvironment(dataDir);
}
export function adapterEnvironment(dir: string): Record<string, string> {
  return { ...childEnvironment(dir), ELECTRON_RUN_AS_NODE: "1" };
}
