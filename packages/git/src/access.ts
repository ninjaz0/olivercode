import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { GitConnection } from "@olivercode/contracts";
import { type Machine, profile } from "./machine.ts";
import { decode, digest, fail, type Git, type Input, run, windows } from "./process.ts";
import { address, type Transfer } from "./remote.ts";
import type { Host } from "./repo.ts";

export type Access = {
  url: string;
  validate: () => void;
  env: NodeJS.ProcessEnv;
  transportGit?: string;
  transportSettings?: string[];
};
export function sshAddress(raw: string) {
  const scp = /^([a-zA-Z0-9_][\w.-]{0,63})@([a-zA-Z0-9.-]+):([\p{L}\p{N}_.~/-]+)$/u.exec(raw);
  const explicit =
    /^ssh:\/\/(?:([a-zA-Z0-9_][\w.-]{0,63})@)?([a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?\/([\p{L}\p{N}_.~/-]+)$/u.exec(
      raw,
    );
  if (!scp && !explicit) return;
  const host = (scp?.[2] ?? explicit?.[2] ?? "").toLowerCase();
  const port = Number(explicit?.[3] ?? 22);
  const path = scp?.[3] ?? explicit?.[4] ?? "";
  if (
    host.length > 253 ||
    !/^[a-z0-9]/.test(host) ||
    host.includes("..") ||
    port < 1 ||
    port > 65535 ||
    path.length > 1700 ||
    path.split("/").some((part) => !part || part === ".." || part === "." || part.startsWith("-"))
  )
    fail("invalid_url");
  return { host, port };
}
// Strings are from the desktop installation, never a repository or the helper
// value. Git invokes its helper and SSH command through its own POSIX shell.
function literal(value: string) {
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(value)) fail("unsafe_path");
  return `'${(windows ? value.replaceAll("\\", "/") : value).replaceAll("'", "'\\''")}'`;
}
export async function findHelper(git: Git, m: Machine, url: string) {
  const result = await run(
    m.installedGit ?? git.exe,
    ["config", "--includes", "--get-urlmatch", "credential.helper", url],
    {
      cwd: git.home,
      env: { ...profile(m), GIT_CEILING_DIRECTORIES: dirname(git.home) },
      accept: [1],
      limit: 8192,
    },
  );
  const text = decode(result.bytes).trim();
  if (!text) return;
  for (const name of ["gh", "osxkeychain", "manager", "manager-core"] as const) {
    const exe = m.helpers?.[name];
    if (!exe || !isAbsolute(exe)) continue;
    const normalized = exe.replaceAll("\\", "/");
    const paths = [normalized, `'${normalized}'`, `"${normalized}"`];
    const ok =
      name === "gh"
        ? ["gh", ...paths].some((p) => text === `!${p} auth git-credential`)
        : text === name || paths.includes(text);
    if (ok)
      return {
        exe,
        name,
        label:
          name === "gh"
            ? "GitHub CLI"
            : name === "osxkeychain"
              ? "macOS 钥匙串"
              : "Git Credential Manager",
      };
  }
}
export async function connection(
  host: Host,
  git: Git,
  url: string,
  transfer: Transfer,
  dir: string,
  githubCli?: string,
) {
  const to = await address(host, url);
  if (to.protocol === "file") fail("invalid_url");
  const m = host.machine,
    ssh = sshAddress(to.url);
  const method = ssh ? ("ssh" as const) : ("https" as const);
  const authority = ssh ? `${ssh.host}:${ssh.port}` : new URL(to.url).host;
  const fingerprints: string[] = [];
  const env: NodeJS.ProcessEnv = {};
  const transportSettings: string[] = [];
  let helper: string | undefined;
  let tool: string | undefined;
  if (ssh) {
    if (!m?.ssh || !m.keyscan) fail("ssh_missing");
    transfer.progress("connecting");
    const result = await run(
      typeof m.keyscan === "string" ? m.keyscan : m.keyscan[0],
      [
        ...(typeof m.keyscan === "string" ? [] : [m.keyscan[1]]),
        "-T",
        "5",
        "-p",
        String(ssh.port),
        "-t",
        "ed25519,ecdsa,rsa",
        ssh.host,
      ],
      {
        cwd: git.home,
        env: { SystemRoot: process.env.SystemRoot, HOME: git.home, USERPROFILE: git.home },
        signal: transfer.signal,
        timeout: 15000,
        limit: 65536,
        accept: [1],
      },
    );
    const keys = new Set<string>();
    for (const line of decode(result.bytes).split(/\r?\n/)) {
      const [, type, blob] = line.trim().split(/\s+/);
      if (
        !type ||
        !blob ||
        !/^(?:ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa)$/.test(type) ||
        !/^[A-Za-z0-9+/]+=*$/.test(blob)
      )
        continue;
      keys.add(`${type} ${blob}`);
    }
    if (!keys.size) fail("ssh_fingerprint");
    const pin = join(dir, randomUUID());
    const name = ssh.port === 22 ? ssh.host : `[${ssh.host}]:${ssh.port}`;
    const contents = [...keys].sort().map((key) => {
      const [type, blob] = key.split(" ");
      const hash = createHash("sha256")
        .update(Buffer.from(blob ?? "", "base64"))
        .digest("base64")
        .replace(/=+$/, "");
      fingerprints.push(`${type} SHA256:${hash}`);
      return `${name} ${key}`;
    });
    await writeFile(pin, `${contents.join("\n")}\n`, { mode: 0o600, flag: "wx" });
    env.GIT_SSH_COMMAND = [
      literal(m.ssh),
      "-F none",
      "-o BatchMode=yes",
      "-o StrictHostKeyChecking=yes",
      "-o UpdateHostKeys=no",
      "-o VerifyHostKeyDNS=no",
      "-o GlobalKnownHostsFile=none",
      "-o ForwardAgent=no",
      `-o UserKnownHostsFile=${literal(`"${pin.replaceAll("\\", "/")}"`)}`,
    ].join(" ");
    env.GIT_SSH_VARIANT = "ssh";
    env.SSH_AUTH_SOCK = m.agent;
    helper = "OpenSSH";
    tool = m.ssh;
  } else if (m) {
    const found =
      (await findHelper(git, m, to.url)) ??
      (githubCli && isAbsolute(githubCli)
        ? { exe: githubCli, name: "gh", label: "GitHub CLI" }
        : undefined);
    if (found) {
      helper = found.label;
      tool = found.exe;
      const args = found.name === "gh" ? " auth git-credential" : "";
      // No store/erase, no arbitrary helper command, no token in the parent.
      const prefix = `HOME=${literal(m.home)} USERPROFILE=${literal(m.home)} XDG_CONFIG_HOME=${literal(m.xdg ?? join(m.home, ".config"))}`;
      const command = `!f() { if test "$1" = get; then ${prefix} ${literal(tool)}${args} get; fi; }; f`;
      transportSettings.push(
        `credential.https://${authority}.helper=${command}`,
        "credential.interactive=false",
      );
      env.APPDATA = m.appData;
      env.LOCALAPPDATA = m.localData;
      env.GH_PROMPT_DISABLED = "1";
    }
  }
  const id = digest([method, authority, tool, fingerprints]);
  const info: GitConnection = {
    planId: randomUUID(),
    version: digest([id, to.url]),
    host: authority,
    method,
    helper,
    fingerprints,
    approved: !!git.state?.approved(id),
  };
  return {
    info,
    url: to.url,
    grant(choice: NonNullable<Input<"clone">["access"]>["choice"]): Access | undefined {
      if (choice === "anonymous" || !helper) {
        if (ssh) fail("ssh_fingerprint");
        return;
      }
      if (choice === "saved" && !info.approved) fail("stale_plan");
      if (choice === "remember")
        git.state?.remember({ id, kind: "host", name: `${authority} · ${helper}` });
      function validate() {
        if (choice !== "once" && !git.state?.approved(id)) fail("stale_plan");
      }
      validate();
      return { url: to.url, validate, env, transportGit: m?.installedGit, transportSettings };
    },
  };
}
