import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, normalize, relative, sep, win32 } from "node:path";
import { ServiceError, type SetupAgent } from "@olivercode/contracts";
import { claude, codex, type Launch } from "../../agents/src/config.ts";
import { launchPlan } from "../../agents/src/process.ts";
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
    args: [],
    script: "https://chatgpt.com/codex/install",
    adapter: codex,
  },
  {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    args: [],
    script: "https://claude.ai/install",
    adapter: claude,
  },
  {
    id: "anti",
    name: "Antigravity",
    command: "agy",
    args: ["acp"],
    script: "https://antigravity.google/cli/install",
  },
  {
    id: "buddy",
    name: "WorkBuddy",
    command: "codebuddy",
    args: ["--acp"],
    script: "https://www.codebuddy.cn/cli/install",
  },
  {
    id: "trae",
    name: "Trae",
    command: "traecli",
    args: ["acp", "serve"],
    script: "https://trae.cn/trae-cli/install",
  },
];

export interface Program {
  agentId: string;
  name: string;
  enabled: boolean;
  path?: string;
  args: string[];
  env: Record<string, string>;
}

export const builtin = (id: string) => builtins.find((b) => b.id === id);

export function defaults(): Program[] {
  return builtins.map(({ id, name, args }) => ({
    agentId: id,
    name,
    enabled: true,
    args: [...args],
    env: {},
  }));
}

export function validateProgram(program: Program, system: SystemInfo) {
  const { path, env, args } = program;
  if (
    path !== undefined &&
    (!path.trim() || /["\r\n\0]/.test(path) || (!isAbsolute(path) && /[/\\:]/.test(path)))
  )
    throw new ServiceError("invalid_path");
  if (args.some((s) => s.includes("\0"))) throw new ServiceError("invalid_argument");
  const names = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    const k = key.toUpperCase();
    if (
      !/^[A-Za-z_][A-Za-z_0-9]*$/.test(key) ||
      value.includes("\0") ||
      ["__PROTO__", "CONSTRUCTOR", "PROTOTYPE", "CODEX_PATH", "CLAUDE_CODE_EXECUTABLE"].includes(
        k,
      ) ||
      names.has(k)
    )
      throw new ServiceError("invalid_environment");
    names.add(k);
  }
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
}

export async function inspectProgram(
  program: Program,
  options: Probe,
  search: Awaited<ReturnType<typeof searchPath>>,
  cancel: AbortSignal,
): Promise<SetupAgent> {
  const { agentId, name, enabled, args, env } = program;
  const item = builtin(agentId);
  const minimumVersion = item?.adapter?.("").minimumCliVersion;
  const path = await findProgram(program.path ?? item?.command ?? "", options.system, search);
  const info: SetupAgent = {
    agentId,
    name,
    enabled,
    source: item ? "builtin" : "custom",
    args: [...args],
    envNames: Object.keys(env),
    path: path ?? program.path,
    terminalLogin: false,
    pathChosen: !!program.path,
    minimumVersion,
    state: path ? "broken" : "missing",
  };
  if (!path) return info;
  checkBatch(path, args, options.system);
  if (!enabled) return { ...info, state: "checking" };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(options.probeTimeoutMs ?? 5000)]);
  try {
    const result = await runWithSignal(options.run, {
      command: path,
      args: ["--version"],
      cwd: options.dataDir,
      homeDir: options.system.homeDir,
      path: search.path,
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
  } catch {
    if (cancel.aborted) throw new ServiceError("cancelled");
  }
  return info;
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
  const id = info.agentId;
  const base: Launch =
    id === "codex" || id === "claude"
      ? (id === "codex" ? codex : claude)(info.path, adapters[id])
      : { id, name: program.name, command: info.path };
  if (!isAbsolute(base.command) || !search.safe(base.command))
    throw new ServiceError("invalid_adapter");
  checkBatch(base.command, program.args, system);
  const env: Record<string, string> = { ...program.env, ...base.env };
  // A .cmd shim may look up node or another helper after the engine changes cwd.
  if (system.platform === "win32") {
    env.NoDefaultCurrentDirectoryInExePath = "1";
    if (!Object.keys(env).some((key) => key.toUpperCase() === "PATH")) env.PATH = search.path;
  }
  return { ...base, args: [...program.args], env };
}
