import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { type GitApi, type Handlers, ServiceError } from "@olivercode/contracts";
import { keyForRoot, validPath } from "@olivercode/snapshots";
import { networkEnvironment } from "../../launcher/proxy.ts";
import type { LocalState } from "./state.ts";

export type Input<K extends keyof typeof GitApi.methods> = Parameters<
  Handlers<typeof GitApi>[K]
>[0];
export type GitEvent = ReturnType<typeof GitApi.events.parse>;
export type Progress = Extract<GitEvent, { type: "progress" }>["phase"];
export type Step = (phase: Progress, percent?: number) => void;
export function fail(code = "git_failed"): never {
  throw new ServiceError(code);
}
export function digest(value: unknown) {
  return createHash("sha256")
    .update(Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest("hex");
}
export function decode(bytes: Buffer) {
  const value = bytes.toString();
  if (!Buffer.from(value).equals(bytes)) fail("invalid_name");
  return value;
}
export function checkPath(path: string) {
  if (!validPath(path) || !path.isWellFormed()) fail("unsafe_path");
  return path;
}
export function checkedOid(value: string | undefined) {
  if (!value || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) fail("missing_history");
  return value;
}
export function branchName(name: string) {
  if (
    !name ||
    name.length > 950 ||
    name.startsWith("-") ||
    name.toUpperCase() === "HEAD" ||
    (!name.startsWith("refs/") && !validPath(name, "win32")) ||
    name === "@" ||
    /[\p{Cc}\p{Bidi_Control}\s~^:?*[\\]|\.{2}|@\{|[./]$/u.test(name) ||
    name.split("/").some((x) => !x || x.startsWith(".") || /\.lock$/i.test(x))
  )
    fail("invalid_branch");
  return name;
}
export function refName(value: string) {
  if (!/^refs\/(heads|remotes)\//.test(value)) fail("invalid_branch");
  return branchName(value);
}
export const windows = process.platform === "win32";
export const same = (a: string, b: string) => keyForRoot(a) === keyForRoot(b);
export async function stat(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (err) {
    if (!["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
}
export async function identity(path: string) {
  const info = await stat(path);
  if (
    !info?.isDirectory() ||
    info.isSymbolicLink() ||
    !info.ino ||
    !same(await realpath(path), path)
  )
    fail("unsafe_path");
  return [info.dev, info.ino].join(":");
}
type Info = NonNullable<Awaited<ReturnType<typeof stat>>>;
export const fingerprint = (s?: Info) =>
  s ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode, s.nlink].join(":") : "-";
export async function regular(path: string, max = 1048576) {
  const info = await stat(path);
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1n || !same(await realpath(path), path)) fail("unsafe_path");
  if (info.size > max) fail("too_large");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const verify = async () => {
      if (fingerprint(await file.stat({ bigint: true })) !== fingerprint(info)) fail("stale_plan");
    };
    await verify();
    const data = await file.readFile();
    await verify();
    if (data.length !== Number(info.size)) fail("stale_plan");
    return data;
  } finally {
    await file.close();
  }
}

type Run = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string | Buffer;
  stdinFile?: number;
  signal?: AbortSignal;
  limit?: number;
  timeout?: number;
  progress?: Step;
  accept?: number[];
  setup?: boolean;
  windowsVerbatimArguments?: boolean;
  transportGit?: string;
  transportSettings?: string[];
};
// No shell interpolation for Git. Never forward child output, URLs, the ambient
// Git environment, or exception messages to IPC or logs.
export async function run(exe: string, args: string[], opts: Run) {
  if (!isAbsolute(exe)) fail("git_missing");
  if (opts.signal?.aborted) fail("cancelled");
  const child = spawn(exe, args, {
    cwd: opts.cwd,
    env: networkEnvironment(opts.env),
    windowsVerbatimArguments: opts.windowsVerbatimArguments,
    windowsHide: true,
    detached: !windows,
    stdio: [opts.stdinFile ?? "pipe", "pipe", "pipe"],
  });
  let error: string | undefined, diagnostic: string | undefined;
  let killing: Promise<void> | undefined;
  function stop(code: string) {
    const pid = child.pid;
    if (error || !pid) return;
    error = code;
    if (child.exitCode !== null || child.signalCode) {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
      return;
    }
    if (windows) {
      killing = new Promise<void>((resolve) => {
        const killer = spawn(
          join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
          ["/PID", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        const finish = () => {
          if (child.exitCode === null) child.kill();
          resolve();
        };
        killer.once("error", finish);
        killer.once("close", finish);
      });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
  const timeout = setTimeout(() => stop("timeout"), opts.timeout ?? 60000);
  const abort = () => stop("cancelled");
  opts.signal?.addEventListener("abort", abort, { once: true });
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout?.on("data", (data: Buffer) => {
    if (opts.setup || error) return;
    size += data.length;
    if (size > (opts.limit ?? 32 * 1024 * 1024)) stop("too_large");
    else chunks.push(data);
  });
  let tail = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    if (opts.setup) return;
    const line = tail + chunk.toString();
    if (
      /remote-https.*(?:not a git command|not found)|unable to find remote helper.*https/i.test(
        line,
      )
    )
      diagnostic ??= "https_missing";
    if (
      /authentication failed|could not read Username|terminal prompts disabled|access denied/i.test(
        line,
      )
    )
      diagnostic ??= "login_required";
    if (opts.progress)
      for (const match of line.matchAll(
        /(Receiving|Resolving|Writing|Updating) (?:objects|deltas|files):\s*(\d{1,3})%/g,
      )) {
        const phase =
          match[1] === "Receiving"
            ? "receiving"
            : match[1] === "Resolving"
              ? "resolving"
              : match[1] === "Writing"
                ? "sending"
                : "checking";
        opts.progress(phase, Math.min(100, Number(match[2])));
      }
    tail = line.slice(-160);
  });
  child.stdin?.on("error", () => {});
  const result = new Promise<number>((resolve) => {
    child.once("error", () => {
      error = opts.setup ? "prepare_failed" : "git_missing";
    });
    child.once("close", (code) => resolve(code ?? -1));
  });
  child.stdin?.end(opts.input);
  const code = await result;
  await killing;
  clearTimeout(timeout);
  opts.signal?.removeEventListener("abort", abort);
  if (error) fail(error);
  if (!opts.setup && code !== 0 && !opts.accept?.includes(code)) fail(diagnostic);
  return { bytes: Buffer.concat(chunks), code };
}

export class Git {
  private readEnvironment?: NodeJS.ProcessEnv;
  reading(env: NodeJS.ProcessEnv) {
    const git: Git = Object.create(this);
    git.readEnvironment = env;
    return git;
  }
  private overrides: string[] = [];
  configured(values: ReadonlyMap<string, string>) {
    if (!values.size) return this;
    const git: Git = Object.create(this);
    git.overrides = [...this.overrides, ...Array.from(values, ([key, value]) => `${key}=${value}`)];
    return git;
  }
  readonly exe: string;
  readonly home: string;
  private readonly bundled?: string;
  readonly state?: LocalState;
  constructor(exe: string, home: string, state?: LocalState) {
    this.state = state;
    this.exe = exe;
    this.home = home;
    const root = dirname(dirname(exe));
    if (existsSync(join(root, "SOURCE.txt"))) this.bundled = root;
  }
  async run(
    cwd: string,
    args: string[],
    opts: Partial<Omit<Run, "cwd" | "setup">> = {},
  ): ReturnType<typeof run> {
    if (opts.transportGit && opts.transportGit !== this.exe) {
      const transport = new Git(opts.transportGit, this.home);
      transport.overrides = this.overrides;
      return transport.run(cwd, args, {
        ...opts,
        transportGit: undefined,
      });
    }
    const system = process.env.SystemRoot ?? "C:\\Windows";
    const env: NodeJS.ProcessEnv = {
      SystemRoot: process.env.SystemRoot,
      PATH: [
        dirname(this.exe),
        ...(windows ? [join(system, "System32"), system] : ["/usr/bin", "/bin"]),
      ].join(delimiter),
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: this.home,
      USERPROFILE: this.home,
      XDG_CONFIG_HOME: this.home,
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: windows ? "NUL" : "/dev/null",
      GIT_CEILING_DIRECTORIES: dirname(cwd),
      GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_ALLOW_PROTOCOL: "",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_LITERAL_PATHSPECS: "1",
      GCM_INTERACTIVE: "Never",
      GIT_PAGER: "",
      ...this.readEnvironment,
      ...opts.env,
    };
    if (this.bundled) {
      env.GIT_EXEC_PATH = join(this.bundled, "libexec", "git-core");
      if (env.GIT_ALLOW_PROTOCOL === "https") {
        if (
          !existsSync(
            join(env.GIT_EXEC_PATH, windows ? "git-remote-https.exe" : "git-remote-https"),
          )
        )
          fail("https_missing");
        const ca = join(this.bundled, "ca-bundle.crt");
        if (!windows && existsSync(ca)) env.GIT_SSL_CAINFO = ca;
      }
    }
    const settings = [
      ...this.overrides,
      ...(windows && this.bundled ? ["http.sslBackend=schannel"] : []),
      "core.protectNTFS=true",
      "core.protectHFS=true",
      "merge.verifySignatures=false",
      "log.showSignature=false",
      "fetch.fsckObjects=true",
      `core.hooksPath=${this.home}`,
      "core.fsmonitor=false",
      "core.longpaths=true",
      "core.untrackedCache=false",
      "core.splitIndex=false",
      "gc.auto=0",
      "maintenance.auto=false",
      "submodule.recurse=false",
      "fetch.recurseSubmodules=false",
      "fetch.writeCommitGraph=false",
      "credential.helper=",
      "http.followRedirects=false",
      "advice.detachedHead=false",
      "branch.autoSetupMerge=false",
      "merge.autoStash=false",
      "commit.gpgSign=false",
      "push.gpgSign=false",
      ...(opts.transportSettings ?? []),
    ];
    return run(this.exe, ["--no-pager", ...settings.flatMap((x) => ["-c", x]), ...args], {
      ...opts,
      cwd,
      env,
    });
  }
  async text(cwd: string, args: string[], opts?: Parameters<Git["run"]>[2]) {
    return decode((await this.run(cwd, args, opts)).bytes).replace(/\r?\n$/, "");
  }
}
