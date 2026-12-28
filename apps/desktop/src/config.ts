import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, posix, resolve } from "node:path";
import { EffectivePolicy } from "@olivercode/contracts";
import { z } from "zod";

const ceiling = z.enum(["ask", "edit", "auto", "all"]);
export const Runtime = z.strictObject({
  network: z
    .strictObject({
      relay: z.string(),
      inherited: z.record(z.string(), z.string()),
      direct: z.boolean(),
      idle: z.boolean(),
    })
    .optional(),
  organization: EffectivePolicy.optional(),
  installed: z.boolean().optional(),
  initialLaunch: z.boolean().optional(),
  permissionCeiling: ceiling.optional(),
  dataDir: z.string().refine(isAbsolute),
  gitPath: z.string().refine(isAbsolute),
  builtinDir: z.string().refine(isAbsolute),
  ai: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("simulation") }),
    z.strictObject({
      mode: z.literal("external"),
      homeDir: z.string().refine(isAbsolute),
      env: z.record(z.string(), z.string()),
      terminalEnv: z.record(z.string(), z.string()),
      adapters: z.strictObject({
        codex: z.string().refine(isAbsolute),
        claude: z.string().refine(isAbsolute),
      }),
    }),
  ]),
  adapter: z.strictObject({
    id: z.literal("test"),
    executable: z.string().refine(isAbsolute),
    script: z.string().refine(isAbsolute),
  }),
});
export type Runtime = z.infer<typeof Runtime>;

// Keep existing simulation data in place. Only a database can grant trust.
// The matching index records native picks.
export function modePaths(root: string, mode: Runtime["ai"]["mode"]) {
  const demo = mode === "simulation";
  return {
    engine: join(root, demo ? "engine" : "engine-real"),
    selected: join(root, demo ? "selected.json" : "selected-real.json"),
  };
}

export function appDirectory(fallback: () => string) {
  // Resolve the OS user's home, independently of Chromium's --user-data-dir.
  // Electron's appData lookup can throw before a new Windows profile exists.
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.platform === "win32" && process.env.APPDATA && isAbsolute(process.env.APPDATA)
        ? process.env.APPDATA
        : fallback();
  const path = join(base, "OliverCode");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return realpathSync.native(path);
}

export function devPath(codeDir: string, profile = process.env.OLIVERCODE_DEV_PROFILE) {
  const hash = createHash("sha256").update(codeDir).digest("hex").slice(0, 16);
  const name = profile ?? hash;
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(name)) throw new Error("invalid_profile");
  // Windows often reports TEMP with a short name such as ZHANGS~1. Every later check compares
  // against the native long form, so start from it.
  const base = realpathSync.native(tmpdir());
  return join(base, `olivercode-dev-${name}`);
}

export function devDirectory(codeDir: string, profile = process.env.OLIVERCODE_DEV_PROFILE) {
  const path = devPath(codeDir, profile);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    realpathSync.native(path) !== path ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  )
    throw new Error("unsafe_profile");
  return path;
}

function executable(path: string) {
  if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error("invalid_executable");
  accessSync(path, constants.X_OK);
  return realpathSync.native(path);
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

export function terminalEnvironment(source: NodeJS.ProcessEnv) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      value !== undefined &&
      !/^(?:(?:ELECTRON|OLIVERCODE)_|OP_(?:SESSION(?:_|$)|SERVICE_ACCOUNT_TOKEN$|CONNECT_TOKEN$))/i.test(
        key,
      )
    )
      env[key] = value;
  }
  return env;
}

// Finder doesn't inherit shell initialization. The setup service still checks
// each candidate against trusted locations and excludes project directories.
export function macSearchPath(home: string, source: NodeJS.ProcessEnv) {
  const prefix = source.NPM_CONFIG_PREFIX ?? source.npm_config_prefix;
  const paths = [
    ...(source.PATH ?? "").split(":"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(prefix && posix.isAbsolute(prefix) ? [posix.join(prefix, "bin")] : []),
    posix.join(home, ".npm-global", "bin"),
    posix.join(home, ".npm-packages", "bin"),
    posix.join(home, ".local", "bin"),
    posix.join(home, ".volta", "bin"),
    posix.join(home, "Library", "pnpm"),
  ];
  return [...new Set(paths.filter(posix.isAbsolute))].join(":");
}

// AI processes only receive explicitly selected variables.
export function aiEnvironment(home: string, source: NodeJS.ProcessEnv = process.env) {
  const env: Record<string, string> = { HOME: home, USERPROFILE: home, PATH: source.PATH ?? "" };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "SystemRoot",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "XDG_CONFIG_HOME",
    "NPM_CONFIG_PREFIX",
  ]) {
    if (source[key]) env[key] = source[key];
  }
  env.XDG_CONFIG_HOME ??= join(home, ".config");
  if (process.platform === "darwin") env.PATH = macSearchPath(home, source);
  return env;
}
function externalAI(codeDir: string): Runtime["ai"] {
  const homeDir = homedir();
  const program = (name: string) =>
    realpathSync.native(
      join(codeDir, "adapters", "node_modules", "@agentclientprotocol", name, "dist", "index.js"),
    );
  return {
    mode: "external",
    homeDir,
    env: aiEnvironment(homeDir),
    terminalEnv: terminalEnvironment(process.env),
    adapters: { codex: program("codex-acp"), claude: program("claude-agent-acp") },
  };
}

// Supplied by the host, never by settings, a project or an IPC message from the page.
export function runtime(
  dataDir: string,
  codeDir: string,
  packaged: boolean,
  confirmed = false,
): Runtime {
  const script = resolve(codeDir, "fake.mjs");
  const realAI = packaged ? confirmed : process.env.OLIVERCODE_REAL_AI === "1";
  if (dirname(script) !== codeDir || !statSync(script).isFile()) throw new Error("missing_adapter");
  return Runtime.parse({
    installed: packaged,
    permissionCeiling: ceiling
      .catch("ask")
      .optional()
      .parse(process.env.OLIVERCODE_PERMISSION_CEILING),
    dataDir,
    gitPath: packaged
      ? executable(join(codeDir, "git", "bin", process.platform === "win32" ? "git.exe" : "git"))
      : systemGit(),
    builtinDir: join(codeDir, "tools"),
    ai: realAI ? externalAI(codeDir) : { mode: "simulation" },
    adapter: {
      id: "test",
      executable: executable(
        packaged ? process.execPath : (process.env.OLIVERCODE_ADAPTER_NODE ?? process.execPath),
      ),
      script,
    },
  });
}

export function childEnvironment(dir: string, source: NodeJS.ProcessEnv = process.env) {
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
    const value = source[key];
    if (value) env[key] = value;
  }
  return env;
}

// Keep engine and adapter policy independent. Never forward the entire host
// environment or real user directories to the development adapter.
export function engineEnvironment(dataDir: string, source: NodeJS.ProcessEnv = process.env) {
  const env = childEnvironment(dataDir, source);
  // Preparation runs in the utility process. Its Windows shell needs these
  // standard paths even when no external AI adapter is enabled.
  for (const [key, value] of Object.entries(source)) {
    if (
      value &&
      /^(?:systemdrive|psmodulepath|programdata|program(?:files|w6432)(?:\(x86\))?|commonprogram(?:files|w6432)(?:\(x86\))?)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  return env;
}
export function adapterEnvironment(dir: string): Record<string, string> {
  return { ...childEnvironment(dir), ELECTRON_RUN_AS_NODE: "1" };
}
