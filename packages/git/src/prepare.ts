import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { GitPreparation } from "@olivercode/contracts";
import { validPath } from "@olivercode/snapshots";
import { digest, fail, identity, regular, run, windows } from "./process.ts";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
async function read(root: string, file: string) {
  const data = await regular(join(root, file), 512 * 1024);
  if (!data) return;
  try {
    const json: unknown = JSON.parse(data.toString().replace(/^\uFEFF/, ""));
    if (record(json)) return { json, hash: digest(data) };
  } catch {
    return;
  }
}
// Suggestions carry no execution rights. Re-read the manifests and identifiable
// local scripts in the actual destination, even for a newly materialized copy.
export async function candidates(directory: string, copy: boolean) {
  await identity(directory);
  const [t3, pkg] = await Promise.all([
    read(directory, "t3.json"),
    read(directory, "package.json"),
  ]);
  const list: GitPreparation[] = [];
  async function add(source: string, value: unknown) {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 4096 ||
      /[\p{Cc}\p{Bidi_Control}]|(?:token|password|api[_-]?key|secret)\s*=|:\/\/[^/\s]+@/iu.test(
        value,
      )
    )
      return;
    const scripts = [];
    for (const match of value.matchAll(
      /(?:^|[\s"'])(?:\.\/)?([\p{L}\p{N}_./-]+\.(?:[cm]?js|ts|sh|ps1|cmd|bat|py|rb))(?=$|[\s"';])/gu,
    )) {
      const path = match[1] ?? "";
      if (!validPath(path, "win32")) return;
      const data = await regular(join(directory, path));
      if (!data) return;
      scripts.push([path, digest(data)]);
    }
    list.push({
      source,
      directory,
      copy,
      planId: randomUUID(),
      command: value,
      version: digest([source, value, t3?.hash, pkg?.hash, scripts, copy]),
    });
  }
  const entries = t3?.json.scripts;
  if (Array.isArray(entries))
    for (const entry of entries.slice(0, 16)) {
      if (record(entry) && entry.runOnWorktreeCreate === true) await add("t3.json", entry.command);
    }
  await add("t3.json", t3?.json.runOnWorktreeCreate);
  const scripts = pkg?.json.scripts;
  if (record(scripts))
    for (const name of ["setup", "prepare"]) await add(`package.json · ${name}`, scripts[name]);
  return list;
}
const inherited =
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|psmodulepath|programdata|allusersprofile|public|program(?:files|w6432)(?:\(x86\))?|commonprogram(?:files|w6432)(?:\(x86\))?|localappdata|appdata|home|homedrive|homepath|userprofile|username|userdomain|user|logname|computername|os|number_of_processors|processor_[a-z0-9_]+|temp|tmp|tmpdir|lang|lc_[a-z]+|shell)$/i;
export async function prepare(plan: GitPreparation, root: string, signal: AbortSignal) {
  const match = (await candidates(root, plan.copy)).find((p) => p.version === plan.version);
  if (!match || match.command !== plan.command) fail("stale_plan");
  const exe = windows
    ? join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      )
    : "/bin/sh";
  const args = windows
    ? [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; $global:LASTEXITCODE=0; & {\n" +
          match.command +
          "\n}; if (!$?) {exit 1}; exit $LASTEXITCODE",
      ]
    : ["-c", match.command];
  // PowerShell takes half a minute to start when the standard Windows variables
  // are missing, and build tools look for their system folders there.
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (inherited.test(key)) env[key] = value;
  const { code } = await run(exe, args, { cwd: root, env, setup: true, signal, timeout: 600000 });
  return { exitCode: code };
}
