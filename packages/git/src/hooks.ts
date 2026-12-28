import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type GitHook, ServiceError } from "@olivercode/contracts";
import { decode, digest, fail, Git, type Input, identity, regular, stat } from "./process.ts";
import type { Transfer } from "./remote.ts";
import { get, type Host, type Repo } from "./repo.ts";

export function hookDirectory(r: Repo) {
  const base = get(r, "core.hookspath");
  if (base == null) return join(r.common, "hooks");
  if (!base || /^[\\/]{2}|^~|^%\(|[\p{Cc}\p{Bidi_Control}]/u.test(base)) fail("hooks_required");
  const dir = resolve(r.root, base);
  const part = relative(r.root, dir);
  if (isAbsolute(part) || part.split(sep).includes("..")) fail("hooks_required");
  return dir;
}
async function source(path: string) {
  const data = await regular(path, 128 * 1024);
  if (!data) return;
  const content = decode(data);
  if (
    /[\0\p{Bidi_Control}]|(?:token|password|api[_-]?key|secret)\s*=\s*["']?[a-zA-Z0-9_-]{6,}|:\/\/[^/\s]+@/iu.test(
      content,
    )
  )
    fail("hook_unreadable");
  return { path, content };
}
export async function hookList(r: Repo, operation: "commit" | "push") {
  const dir = hookDirectory(r);
  const list: GitHook[] = [];
  if (!(await stat(dir))) return list;
  await identity(dir);
  const names =
    operation === "commit"
      ? ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]
      : ["pre-push"];
  for (const name of names) {
    const script = await source(join(dir, name));
    if (!script) continue;
    const dependencies = [];
    const files =
      basename(dir) === "_"
        ? [join(dir, "h"), join(dirname(dir), name)]
        : [join(dir, "_", "husky.sh")];
    for (const path of files) {
      const extra = await source(path);
      if (extra) dependencies.push(extra);
    }
    const id = digest([r.common, await identity(r.common), script, dependencies]);
    list.push({ ...script, name, dependencies, digest: id, approved: !!r.git.state?.approved(id) });
  }
  return list;
}
type Choice = Input<"commit">["hookChoice"];
export function approve(r: Repo, hooks: GitHook[], choice: Choice) {
  if (!hooks.length || choice === "skip") return false;
  if (!choice && hooks.some((h) => !h.approved)) fail("hooks_required");
  for (const hook of hooks) {
    if (!choice && !r.git.state?.approved(hook.digest)) fail("stale_plan");
    if (choice === "remember")
      r.git.state?.remember({ id: hook.digest, kind: "hook", name: hook.path });
  }
  return true;
}
export async function runHook(
  host: Host,
  r: Repo,
  hook: GitHook,
  transfer: Transfer,
  env: NodeJS.ProcessEnv,
  args: string[],
  input?: string,
) {
  const current = (await hookList(r, hook.name === "pre-push" ? "push" : "commit")).find(
    (h) => h.name === hook.name,
  );
  if (!current || current.digest !== hook.digest) fail("stale_plan");
  const dir = await mkdtemp(join(dirname(r.git.home), "hook-"));
  try {
    transfer.progress("hooks");
    const file = join(dir, "input");
    if (input) await writeFile(file, input, { flag: "wx", mode: 0o600 });
    const git = host.machine?.installedGit ? new Git(host.machine.installedGit, r.git.home) : r.git;
    const result = await git.run(
      r.root,
      [
        "-c",
        `core.hooksPath=${dirname(hook.path)}`,
        "hook",
        "run",
        ...(input ? [`--to-stdin=${file}`] : []),
        hook.name,
        "--",
        ...args,
      ],
      {
        env: { ...env, PATH: process.env.PATH },
        signal: transfer.signal,
        timeout: 600000,
        accept: [1, 2, 126, 127, 128],
      },
    );
    if (result.code !== 0) fail("hook_rejected");
  } catch (error) {
    if (
      error instanceof ServiceError &&
      ["cancelled", "timeout", "stale_plan"].includes(error.code)
    )
      throw error;
    fail("hook_rejected");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
export function needsSigning(r: Repo) {
  return !/^(false|no|0|off)$/i.test(get(r, "commit.gpgsign") ?? "false");
}
export async function sign(
  host: Host,
  r: Repo,
  args: string[],
  env: NodeJS.ProcessEnv,
  input: string,
  transfer: Transfer,
) {
  const m = host.machine;
  if (!m?.installedGit || !m.gpg) fail("signing_required");
  const key = get(r, "user.signingkey");
  if (key && !/^(?:0x)?[\da-f]{8,64}$/i.test(key)) fail("signing_required");
  transfer.progress("signing");
  const git = new Git(m.installedGit, r.git.home);
  return git
    .text(
      r.root,
      ["-c", "gpg.format=openpgp", "-c", `gpg.program=${m.gpg}`, ...args, `-S${key ?? ""}`],
      {
        env: { ...env, HOME: m.home, USERPROFILE: m.home, PATH: process.env.PATH },
        input,
        signal: transfer.signal,
        timeout: 120000,
      },
    )
    .catch((error: unknown) => {
      if (error instanceof ServiceError && ["timeout", "cancelled"].includes(error.code))
        throw error;
      fail("signing_required");
    });
}
