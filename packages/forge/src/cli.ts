import { spawn } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { type ForgeConnection, ForgeHost, ForgeScope } from "@olivercode/contracts";
import { z } from "zod";
import { networkEnvironment } from "../../launcher/proxy.ts";
import { artifact, type Download, install, release, trusted } from "./install.ts";
import { createGitHubRequest } from "./issues.ts";
import { codeOf, fail, hash, type Input, json, Plans, type Records, repoKey } from "./safety.ts";

type Run = { signal?: AbortSignal; input?: unknown; device?: (code: string) => void };
type Result = { out: string; code: number; error: string };
export type Runner = (args: string[], options: Run) => Promise<Result>;
const windows = process.platform === "win32";
export function runner(
  exe: string,
  dir: string,
  home: string,
  source: NodeJS.ProcessEnv,
  prefix: string[] = [],
): Runner {
  return async (args, options) => {
    if (!isAbsolute(exe) || options.signal?.aborted) fail("cancelled");
    const cwd = await mkdtemp(join(dir, "run-"));
    const system = source.SystemRoot ?? "C:\\Windows";
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: source.XDG_CONFIG_HOME ?? join(home, ".config"),
      APPDATA: source.APPDATA,
      LOCALAPPDATA: source.LOCALAPPDATA,
      SystemRoot: source.SystemRoot,
      WINDIR: source.SystemRoot,
      TEMP: cwd,
      TMP: cwd,
      TMPDIR: cwd,
      PATH: [
        dirname(exe),
        ...(windows ? [join(system, "System32"), system] : ["/usr/bin", "/bin"]),
      ].join(delimiter),
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
      GH_PROMPT_DISABLED: "1",
      GH_TELEMETRY: "false",
      GH_CACHE_DIR: cwd,
      GH_PAGER: "cat",
      NO_COLOR: "1",
      LANG: "C",
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(cwd, "gitconfig"),
      GIT_TERMINAL_PROMPT: "0",
      GIT_CEILING_DIRECTORIES: dirname(cwd),
    };
    try {
      const child = spawn(exe, [...prefix, ...args], {
        env: networkEnvironment(env),
        cwd,
        windowsHide: true,
        stdio: "pipe",
        detached: !windows,
      });
      let failure: string | undefined,
        diagnostic = "offline",
        tail = "",
        seen = false,
        total = 0;
      const chunks: Buffer[] = [];
      function stop(reason: string) {
        const pid = child.pid;
        if (failure || !pid || child.exitCode !== null || child.signalCode) return;
        failure = reason;
        if (windows) {
          const killer = spawn(
            join(system, "System32", "taskkill.exe"),
            ["/PID", String(pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          const finish = () => {
            if (child.exitCode === null) child.kill();
          };
          killer.once("error", finish);
          killer.once("close", finish);
        } else {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      }
      const inspect = (chunk: Buffer) => {
        total += chunk.length;
        if (total > 12 * 1024 * 1024) return stop("too_large");
        const s = tail + chunk.toString();
        if (!seen && options.device) {
          const match = /one-time code[:\s]+([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(s);
          if (match?.[1]) {
            seen = true;
            options.device(match[1].toUpperCase());
          }
        }
        if (/rate limit|HTTP 429/i.test(s)) diagnostic = "rate_limited";
        else if (/HTTP 401|gh auth login/i.test(s)) diagnostic = "login_required";
        else if (/HTTP 404/i.test(s)) diagnostic = "not_found";
        else if (/HTTP 403/i.test(s)) diagnostic = "forbidden";
        else if (/HTTP 4\d\d/i.test(s)) diagnostic = "rejected";
        else if (
          args.at(-1) === "graphql" &&
          /cannot query field|doesn't exist on type|unknown argument|undefinedField/i.test(s)
        )
          diagnostic = "unsupported";
        tail = s.slice(-100);
      };
      child.stderr.on("data", inspect);
      child.stdout.on("data", (b: Buffer) => {
        if (args[0] === "auth" && args[1] !== "status") return inspect(b);
        total += b.length;
        if (total > 12 * 1024 * 1024) stop("too_large");
        else chunks.push(b);
      });
      const abort = () => stop("cancelled"),
        timer = setTimeout(() => stop("timeout"), options.device ? 600000 : 90000);
      const exit = new Promise<number>((resolve) => {
        child.once("error", () => {
          failure = "gh_missing";
        });
        child.once("close", (code) => resolve(code ?? -1));
      });
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
      child.stdin.on("error", () => {});
      child.stdin.end(options.input === undefined ? undefined : JSON.stringify(options.input));
      const code = await exit;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (failure) fail(failure);
      return { out: Buffer.concat(chunks).toString(), code, error: diagnostic };
    } finally {
      await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  };
}
export interface CliOptions {
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  projects: Iterable<string>;
  // Tests inject the process boundary. Simulation never falls back to a system executable.
  simulate?: boolean;
  fake?: Runner;
  download?: Download;
}
export type Api = (
  host: string,
  path: string,
  input?: unknown,
  method?: string,
  signal?: AbortSignal,
) => Promise<unknown>;
const account = z.object({
  host: z.string().optional(),
  login: ForgeScope.shape.account,
  active: z.boolean(),
  state: z.string(),
  tokenSource: z.string().nullish(),
});
const publicFields = "[.hosts[][] | {host,login,active,state,tokenSource}]";
export function createCli(config: CliOptions, store: Records) {
  const { dir, home, env, projects } = config;
  const plans = new Plans<Input<"setupPlan">>();
  const registered = (host: string) =>
    host === "github.com" || store.get("host", host, z.boolean()) === true;
  const selected = (repo: ForgeScope["repo"]) =>
    store.get("choice", repoKey(repo), z.string()) ??
    store.get("choice", repoKey(repo).split("/").slice(0, 2).join("/"), z.string());
  async function program() {
    if (config.fake) return { run: config.fake, identity: "fixture", version: release };
    if (config.simulate) return;
    const exe = await trusted(dir, projects, env);
    if (!exe) return;
    const s = await lstat(exe),
      run = runner(exe, dir, home, env);
    const r = await run(["--version"], {});
    const v = /^gh version (2\.(\d+)\.\d+)\b/.exec(r.out);
    if (r.code || !v?.[1] || Number(v[2]) < 81) fail("outdated");
    return { run, identity: hash([exe, s.ino, s.mtimeMs, s.size]), version: v[1] };
  }
  async function run(args: string[], opt: Run = {}) {
    const result = await ((await program()) ?? fail("gh_missing")).run(args, opt);
    if (result.code) fail(result.error);
    return result.out;
  }
  async function accounts(host: string, exec: Runner) {
    const result = await exec(
      ["auth", "status", "--hostname", host, "--json", "hosts", "--jq", publicFields],
      {},
    );
    if (!result.out.trim()) return [];
    return z
      .array(account)
      .parse(json(result.out))
      .filter((a) => !a.host || a.host === host)
      .map((a): ForgeConnection["accounts"][number] => ({
        login: a.login,
        valid: a.state === "success" && result.code === 0,
        active: a.active,
        storage: /^(?:keyring|keychain|credential manager)$/i.test(a.tokenSource ?? "")
          ? "secure"
          : /hosts\.yml|file|plain/i.test(a.tokenSource ?? "")
            ? "plaintext"
            : "unknown",
      }));
  }
  const api: Api = async (
    host,
    path,
    input,
    method = input === undefined ? "GET" : "POST",
    signal,
  ) => {
    if (
      !registered(host) ||
      !ForgeHost.safeParse(host).success ||
      !/^(?:graphql|user(?:\/repos)?|repos\/[\w.-]+\/[\w.-]+\/?[^\\\s{}#:]*)$/.test(path) ||
      path.includes("..")
    )
      fail();
    const out = await run(
      [
        "api",
        "--hostname",
        host,
        "--method",
        method,
        ...(input === undefined ? [] : ["--input", "-"]),
        path,
      ],
      { input, signal },
    );
    return out.trim() ? json(out) : null;
  };
  async function connection({ host, repo }: Input<"connection">): Promise<ForgeConnection> {
    if (repo && repo.host !== host) fail();
    const choice = repo && selected(repo);
    const programInfo = await program();
    const base = {
      host,
      selected: choice,
      installed: !!programInfo,
      version: programInfo?.version,
      git: "unknown" as const,
      accounts: [],
    };
    if (!programInfo) return { ...base, api: "missing" };
    if (!registered(host)) return { ...base, api: "login" };
    const list = await accounts(host, programInfo.run);
    const current = list.find((a) => a.active && a.valid);
    const status = { ...base, accounts: list, active: current?.login };
    if (!current) return { ...status, api: "login" };
    if (choice && current.login !== choice) return { ...status, api: "mismatch" };
    try {
      const user = z.object({ login: ForgeScope.shape.account }).parse(await api(host, "user"));
      return { ...status, api: user.login === current.login ? "ok" : "mismatch" };
    } catch (e) {
      return {
        ...status,
        api:
          codeOf(e) === "rate_limited"
            ? "limited"
            : codeOf(e) === "forbidden"
              ? "denied"
              : "offline",
      };
    }
  }
  async function verify(scope: ForgeScope, signal?: AbortSignal) {
    const { repo, account } = scope;
    const choice = selected(repo);
    if (choice && choice !== account) fail("account_mismatch");
    if (!registered(repo.host)) fail("login_required");
    const actor = z
      .object({ login: ForgeScope.shape.account })
      .parse(await api(repo.host, "user", undefined, "GET", signal));
    if (actor.login !== account || choice !== selected(repo)) fail("account_mismatch");
  }
  async function select({ repo, account, organization }: Input<"select">) {
    const status = await connection({ host: repo.host });
    if (!status.accounts.some((a) => a.valid && a.login === account)) fail("login_required");
    store.put(
      "choice",
      organization ? repoKey(repo).split("/").slice(0, 2).join("/") : repoKey(repo),
      account,
    );
  }
  async function inspect(input: Input<"setupPlan">) {
    if (config.simulate) fail("simulation_only");
    const p = await program();
    if (input.kind === "install" && p) fail("already_installed");
    if (input.kind !== "install" && !p) fail("gh_missing");
    if (input.kind === "login" && !(windows || process.platform === "darwin"))
      fail("unsupported_platform");
    const list = p && registered(input.host) ? await accounts(input.host, p.run) : [];
    if (input.kind === "switch" && !list.some((a) => a.login === input.account && a.valid))
      fail("login_required");
    return hash([input, p?.identity, list, release]);
  }
  async function setupPlan(input: Input<"setupPlan">) {
    const version = await inspect(input);
    return {
      ...input,
      ...plans.add(input, version),
      ...(input.kind === "install" ? artifact() : {}),
    };
  }
  async function setup(input: Input<"setup">, signal: AbortSignal, device: (code: string) => void) {
    const op = plans.take(input),
      host = op.host;
    if ((await inspect(op)) !== input.version) fail("stale_plan");
    if (op.kind === "install") await install(dir, signal, config.download);
    else {
      if (op.kind === "login")
        await run(
          [
            "auth",
            "login",
            "--web",
            "--hostname",
            host,
            "--git-protocol",
            "https",
            "--skip-ssh-key",
          ],
          { signal, device },
        );
      else
        await run(["auth", "switch", "--hostname", host, "--user", op.account ?? fail()], {
          signal,
        });
      store.put("host", host, true);
    }
    const status = await connection({ host });
    if (op.kind === "switch" && status.active !== op.account) fail("account_mismatch");
    return status;
  }
  const request = createGitHubRequest(verify, api);
  return { connection, setup, setupPlan, select, verify, api, request, run, registered };
}
export type Cli = ReturnType<typeof createCli>;
