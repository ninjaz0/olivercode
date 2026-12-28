import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, normalize, relative, sep, win32 } from "node:path";
import {
  type ModelChoice,
  ServiceError,
  type SetupAgent,
  type SetupModel,
  type UpdatePreferences,
} from "@olivercode/contracts";
import { claude, codex, type Launch } from "../../agents/src/config.ts";
import { launchPlan } from "../../agents/src/process.ts";
import { vendors } from "../../agents/src/vendors/index.ts";
import { vendorOptions } from "../../agents/src/vendors/options.ts";
import { piArguments } from "../../agents/src/vendors/pi.ts";
import { registryPath, registryPlan, verifyFile } from "./catalog.ts";
import { mergeEnvironment, validateArgs, validateVariables } from "./policy.ts";
import { type Runner, runWithSignal } from "./runtime.ts";

export interface SystemInfo {
  platform: "darwin" | "linux" | "win32";
  homeDir: string;
  path: string;
  // Include every task root, including untrusted and currently closed projects.
  projectDirs: () => readonly string[];
  localAppData?: string;
  appData?: string;
  npmPrefix?: string;
  systemRoot?: string;
  // Override standard system bin directories, e.g. to isolate a test.
  systemBins?: readonly string[];
}

export const builtins = [
  {
    id: "codex",
    name: "Codex",
    command: "codex",
    // Browser sign-in via ACP is available. Keep the CLI fallback private.
    login: { terminal: false, args: ["login"] },
    args: [],
    script: "https://chatgpt.com/codex/install",
    adapter: codex,
  },
  {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    login: { terminal: true, args: ["auth", "login", "--claudeai"] },
    args: [],
    script: "https://claude.ai/install",
    adapter: claude,
  },
  {
    id: "anti",
    name: "Antigravity",
    command: "agy",
    login: { terminal: true, args: ["login"] },
    args: ["acp"],
    script: "https://antigravity.google/cli/install",
  },
  ...vendors.map((v) => ({ ...v, adapter: undefined })),
];

export interface Program {
  agentId: string;
  name: string;
  enabled: boolean;
  path?: string;
  args: string[];
  argumentsReceipt?: string;
  // Legacy values only until the vault commit, or a short-lived launch copy.
  env: Record<string, string>;
  envRefs?: Record<string, string>;
  driverId?: string;
  profile?: string;
  revision?: string;
  boundary?: string;
  models?: ModelChoice[];
  defaultModelId?: string;
  fallbackModelId?: string;
  color?: SetupAgent["color"];
  vendor?: SetupAgent["vendor"];
  loginMethod?: string;
  timeoutSeconds?: number;
  registryId?: string;
  receipt?: string;
  updates?: UpdatePreferences;
  lastModels?: SetupModel[];
}

export const builtin = (id: string) => builtins.find((b) => b.id === id);

export function defaults(): Program[] {
  return builtins.slice(0, 5).map(({ id, name, args }) => ({
    agentId: id,
    name,
    enabled: true,
    args: [...args],
    env: {},
  }));
}

export const driverOf = (p: Program) => p.driverId ?? p.agentId;
export const groupOf = (p: Program) =>
  p.profile ?? (builtin(driverOf(p)) ? driverOf(p) : "unknown");
export function profileKey(driver: string) {
  if (driver === "pi") return "PI_CODING_AGENT_DIR";
  if (driver === "codex") return "CODEX_HOME";
  if (driver === "claude") return "CLAUDE_CONFIG_DIR";
}
export async function profileEnv(p: Program, dir: string): Promise<Record<string, string>> {
  const key = profileKey(driverOf(p));
  if (!p.profile || !key) return {};
  const root = await realpath(dir);
  const profiles = join(root, "profiles");
  const target = join(profiles, p.profile);
  for (const path of [profiles, target]) {
    await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw new ServiceError("unsafe_path");
    });
    if ((await realpath(path)) !== path || !(await stat(path)).isDirectory())
      throw new ServiceError("unsafe_path");
  }
  return { [key]: target };
}
export function argumentsReceipt(program: Program) {
  return createHash("sha256")
    .update(JSON.stringify([driverOf(program), program.path, program.args]))
    .digest("hex");
}
export function validateProgram(
  program: Program,
  system: SystemInfo,
  legacy = false,
  managed = false,
) {
  const { path, env, args } = program;
  if (
    path !== undefined &&
    (!path.trim() || /["\r\n\0]/.test(path) || (!isAbsolute(path) && /[/\\:]/.test(path)))
  )
    throw new ServiceError("invalid_path");
  if (
    !/^[a-z0-9_-]{1,128}$/i.test(program.agentId) ||
    !program.name.trim() ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(program.name)
  )
    throw new ServiceError("invalid_argument");
  if (legacy) return;
  vendorOptions(driverOf(program), program.vendor);
  const unrecognized = validateArgs(args);
  const driver = builtin(driverOf(program));
  if (driver?.id === "pi" && !piArguments(args)) throw new ServiceError("unsafe_argument");
  // These switches override persistent auto-approval or self-update settings.
  if (
    driver?.args.some((a) => ["--ask", "--approval-mode", "--no-auto-update"].includes(a)) &&
    !driver.args.every((value, i) => args[i] === value)
  )
    throw new ServiceError("unsafe_argument");
  if (driver && managed && !program.registryId) {
    if (!driver.args.every((value, i) => args[i] === value))
      throw new ServiceError("unsafe_argument");
  }
  if (
    managed &&
    program.agentId !== "draft" &&
    unrecognized.length &&
    argumentsReceipt(program) !== program.argumentsReceipt
  )
    throw new ServiceError("unknown_argument");
  validateVariables({ ...program.envRefs, ...env });
  if (path) checkBatch(path, args, system);
}

function checkBatch(file: string, args: string[], system: SystemInfo) {
  if (system.platform !== "win32") return;
  try {
    launchPlan(file, args, "win32");
  } catch {
    throw new ServiceError("invalid_argument");
  }
}

function directories(s: SystemInfo) {
  const win = s.platform === "win32";
  const local = s.localAppData ?? join(s.homeDir, "AppData", "Local");
  const roaming = s.appData ?? join(s.homeDir, "AppData", "Roaming");
  const bins = [join(s.homeDir, ".local", "bin")];
  if (win) {
    bins.push(join(local, "Programs", "OpenAI", "Codex", "bin"));
    for (const tool of ["agy", "codebuddy", "codex", "traecli"])
      bins.push(join(local, tool, "bin"));
    bins.push(
      join(roaming, "npm"),
      join(local, "Microsoft", "WinGet", "Links"),
      join(local, "Microsoft", "WindowsApps"),
    );
  }
  if (s.npmPrefix) bins.push(win ? s.npmPrefix : join(s.npmPrefix, "bin"));
  bins.push(
    ...(s.systemBins ?? (win ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])),
  );
  for (const part of s.path.split(win ? ";" : delimiter)) bins.push(part.replace(/^"(.+)"$/, "$1"));
  return bins;
}

function inTree(root: string, path: string, win: boolean) {
  const diff = win ? win32.relative(root.toLowerCase(), path.toLowerCase()) : relative(root, path);
  return (
    !(win ? win32.isAbsolute(diff) : isAbsolute(diff)) &&
    diff !== ".." &&
    !diff.startsWith(win ? "..\\" : `..${sep}`)
  );
}

export async function safeRoot(system: SystemInfo, dataDir: string) {
  const working = await realpath(dataDir);
  for (const project of system.projectDirs()) {
    if (inTree(await realpath(project).catch(() => project), working, system.platform === "win32"))
      throw new ServiceError("unsafe_path");
  }
  return working;
}
export async function searchPath(system: SystemInfo, dataDir: string) {
  const win = system.platform === "win32";
  const forbidden = [dataDir, ...system.projectDirs()].filter(isAbsolute);
  const roots = [
    ...forbidden,
    ...(await Promise.all(forbidden.map((p) => realpath(p).catch(() => p)))),
  ];
  const safe = (p: string) =>
    isAbsolute(p) &&
    !/^(?:\\\\|\/\/)/.test(p) &&
    !p.includes("\0") &&
    !roots.some((r) => inTree(r, p, win));
  const dirs = new Map<string, string>();
  for (const d of directories(system)) {
    if (!safe(d) || /(?:^|[/\\])node_modules[/\\]\.bin(?:[/\\]|$)/i.test(d)) continue;
    const dir = normalize(d);
    const key = win ? dir.toLowerCase() : dir;
    if (dirs.has(key)) continue;
    const real = await realpath(dir).catch(() => undefined);
    if (real && safe(real)) dirs.set(key, dir);
  }
  return { dirs: [...dirs.values()], safe, path: [...dirs.values()].join(win ? ";" : delimiter) };
}

export async function findProgram(
  command: string,
  system: SystemInfo,
  search: Awaited<ReturnType<typeof searchPath>>,
) {
  const win = system.platform === "win32";
  const paths = isAbsolute(command) ? [command] : search.dirs.map((d) => join(d, command));
  for (const path of paths) {
    const candidates = !win
      ? [path]
      : /\.(cmd|exe)$/i.test(path)
        ? [path]
        : [`${path}.exe`, `${path}.cmd`];
    for (const file of candidates) {
      if (!search.safe(file)) continue;
      try {
        const real = await realpath(file);
        if (!search.safe(real) || !(await stat(real)).isFile()) continue;
        if (win && /\.cmd$/i.test(file)) checkBatch(file, ["--version"], system);
        if (!win) await access(real, constants.X_OK);
        return file;
      } catch {
        // A broken link or inaccessible file must not hide another installation.
      }
    }
  }
}

function oldVersion(version: string, minimum: string, pre: boolean) {
  const actual = version.split(".").map(Number);
  for (const [i, required] of minimum.split(".").map(Number).entries()) {
    if (actual[i] !== required) return (actual[i] ?? 0) < required;
  }
  return pre;
}

export interface Probe {
  system: SystemInfo;
  dataDir: string;
  run: Runner;
  probeTimeoutMs?: number;
  managed?: boolean;
}

export async function inspectProgram(
  program: Program,
  options: Probe,
  search: Awaited<ReturnType<typeof searchPath>>,
  cancel: AbortSignal,
): Promise<SetupAgent> {
  const { agentId, name, enabled, args, env } = program;
  const driver = driverOf(program);
  const item = builtin(driver);
  const minimumVersion =
    item?.adapter?.("").minimumCliVersion ??
    (item && "minimum" in item
      ? (options.system.platform === "win32" && item.minimumWindows) || item.minimum
      : undefined);
  const path = program.registryId
    ? program.path
    : await findProgram(program.path ?? item?.command ?? "", options.system, search);
  const info: SetupAgent = {
    agentId,
    name,
    enabled,
    source: item ? "builtin" : "custom",
    args: [...args],
    envNames: [...new Set([...Object.keys(program.envRefs ?? {}), ...Object.keys(env)])],
    driverId: driver,
    loginGroupId: groupOf(program),
    loginScope: program.profile ? "separate" : item ? "shared" : "unknown",
    canIsolate: !!profileKey(driver),
    configDir: program.profile
      ? join(await realpath(options.dataDir), "profiles", program.profile)
      : profileKey(driver)
        ? driver === "pi"
          ? join(options.system.homeDir, ".pi", "agent")
          : join(options.system.homeDir, driver === "codex" ? ".codex" : ".claude")
        : undefined,
    removable: !!program.driverId || !builtin(agentId),
    argumentTarget: item?.adapter ? "adapter" : "cli",
    defaultModelId: program.defaultModelId,
    fallbackModelId: program.fallbackModelId,
    color: program.color,
    loginMethod: program.loginMethod,
    vendor: program.vendor,
    timeoutSeconds: program.timeoutSeconds,
    path: path ?? program.path,
    terminalLogin: false,
    pathChosen: !!program.path,
    minimumVersion,
    state: path ? "broken" : "missing",
  };
  try {
    validateProgram(program, options.system, false, options.managed);
    if (path) checkBatch(path, args, options.system);
  } catch (error) {
    return {
      ...info,
      args: [],
      state: "broken",
      argumentIssue: error instanceof ServiceError ? error.code : "invalid_argument",
    };
  }
  if (!path) return info;
  if (!enabled) return { ...info, state: "checking" };
  if (!(await safeRoot(options.system, options.dataDir).catch(() => undefined))) return info;
  if (program.registryId) {
    try {
      const plan = registryPlan(options.system, agentId, { path });
      if (path !== (await registryPath(options.dataDir, plan))) return info;
      await verifyFile(path, plan);
      return {
        ...info,
        registryVersions: plan.registryVersions,
        state: "ready",
        version: plan.version,
      };
    } catch {
      return info;
    }
  }
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(options.probeTimeoutMs ?? 5000)]);
  try {
    const result = await runWithSignal(options.run, {
      command: path,
      args: ["--version"],
      cwd: options.dataDir,
      homeDir: options.system.homeDir,
      path: search.path,
      profile: await profileEnv(program, options.dataDir),
      signal,
    });
    if (signal.aborted) throw new ServiceError("timeout");
    if (result.exitCode !== 0) return info;
    const version = result.stdout
      .slice(0, 4096)
      .match(/(?:^|[\s/v])(\d{1,8}\.\d{1,8}\.\d{1,8})(-[\w.-]+)?(?=[\s+)]|$)/i);
    if (!version?.[1] && item) return info;
    info.version = version?.[1];
    info.state =
      minimumVersion && info.version && oldVersion(info.version, minimumVersion, !!version?.[2])
        ? "outdated"
        : "ready";
    info.terminalLogin = info.state === "ready" && item?.login.terminal === true;
  } catch {
    if (cancel.aborted) throw new ServiceError("cancelled");
  }
  return info;
}

// Service-only. No adapter flags, arbitrary page arguments or shell commands.
export interface LoginCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
  cwdParent: string;
}

export async function loginOf(
  info: SetupAgent,
  program: Program,
  { system, dataDir }: Probe,
  baseEnv: Record<string, string> = {},
): Promise<LoginCommand | undefined> {
  const login = builtin(driverOf(program))?.login;
  if (
    !login?.terminal ||
    !info.terminalLogin ||
    !program.enabled ||
    !info.enabled ||
    info.state !== "ready" ||
    !info.path
  )
    return;
  const search = await searchPath(system, dataDir);
  const file = await findProgram(info.path, system, search);
  if (!file) return;
  const win = system.platform === "win32";
  const cwdParent = await safeRoot(system, dataDir);
  const args = [...login.args];
  checkBatch(file, args, system);
  const env = mergeEnvironment(
    {
      HOME: system.homeDir,
      USERPROFILE: system.homeDir,
      XDG_CONFIG_HOME: join(system.homeDir, ".config"),
    },
    baseEnv,
    program.env,
  );
  if (win) {
    // Windows compares names without regard to case. Avoid two different PATHs.
    for (const key of Object.keys(env)) {
      if (/^(path|NoDefaultCurrentDirectoryInExePath)$/i.test(key)) delete env[key];
    }
    if (system.localAppData) env.LOCALAPPDATA ??= system.localAppData;
    if (system.appData) env.APPDATA ??= system.appData;
    env.NoDefaultCurrentDirectoryInExePath = "1";
  }
  env.PATH = search.path;
  return { file, args, env, cwdParent };
}

export interface Adapters {
  codex: string;
  claude: string;
}

export function launchOf(
  info: SetupAgent,
  program: Program,
  adapters: Adapters,
  system: SystemInfo,
  search: Awaited<ReturnType<typeof searchPath>>,
): Launch | undefined {
  if (!info.enabled || info.state !== "ready" || !info.path) return;
  const id = driverOf(program);
  const base: Launch =
    id === "codex" || id === "claude"
      ? (id === "codex" ? codex : claude)(info.path, adapters[id])
      : { id, name: program.name, command: info.path };
  if (!isAbsolute(base.command) || (!program.registryId && !search.safe(base.command)))
    throw new ServiceError("invalid_adapter");
  const { args: extra, kiroMode } = vendorOptions(id, program.vendor, info.version);
  const args = [...program.args, ...extra];
  checkBatch(base.command, args, system);
  const env: Record<string, string> = { ...program.env, ...base.env };
  // A .cmd shim may look up node or another helper after the engine changes cwd.
  if (system.platform === "win32") {
    env.NoDefaultCurrentDirectoryInExePath = "1";
    if (!Object.keys(env).some((key) => key.toUpperCase() === "PATH")) env.PATH = search.path;
  }
  return {
    ...base,
    id: program.agentId,
    name: program.name,
    args,
    env,
    ...(program.vendor && { vendor: program.vendor }),
    ...(kiroMode && { kiroMode }),
  };
}
