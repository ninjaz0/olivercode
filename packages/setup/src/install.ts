import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { type InstallProgress, ServiceError } from "@olivercode/contracts";
import { builtin, builtins, type Probe, type SystemInfo, searchPath } from "./programs.ts";
import {
  abortable,
  type Downloader,
  interrupted,
  maxScriptSize,
  runWithSignal,
} from "./runtime.ts";

function plan(agentId: string, system: SystemInfo) {
  const item = builtin(agentId);
  if (!item?.script) throw new ServiceError("no_installer");
  const windows = system.platform === "win32";
  const file = windows ? "install.ps1" : "install.sh";
  const source = item.script + (windows ? ".ps1" : ".sh");
  const shell = agentId === "codex" || agentId === "trae" ? "/bin/sh" : "/bin/bash";
  const executable = windows
    ? win32.join(
        system.systemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      )
    : shell;
  const args = windows
    ? [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Content -LiteralPath .\\install.ps1 -Encoding UTF8 -Raw | Invoke-Expression",
      ]
    : ["./install.sh"];
  return { file, source, executable, args };
}

export function installPlan(agentId: string, system: SystemInfo) {
  const { source, executable, args } = plan(agentId, system);
  return {
    source,
    command: [executable, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" "),
    ...(agentId === "buddy" && { note: "安装 CodeBuddy 命令行，不会安装 WorkBuddy 桌面版。" }),
  };
}

export async function installProgram(
  agentId: string,
  options: Probe & { download: Downloader },
  signal: AbortSignal,
  progress: (phase: InstallProgress["phase"], percent?: number) => void,
  recheck?: () => Promise<void>,
) {
  const { file, source, executable, args } = plan(agentId, options.system);
  const search = await searchPath(options.system, options.dataDir);
  const cwd = await mkdtemp(join(options.dataDir, "setup-"));
  try {
    progress("downloading", 0);
    let last = 0;
    let downloading = true;
    const bytes = await abortable(signal, () =>
      options.download({
        url: source,
        signal,
        progress: (percent) => {
          if (
            downloading &&
            !signal.aborted &&
            Number.isFinite(percent) &&
            percent >= last + 1 &&
            percent <= 100
          ) {
            last = Math.floor(percent);
            progress("downloading", last);
          }
        },
      }),
    )
      .finally(() => {
        downloading = false;
      })
      .catch(() => {
        throw signal.aborted ? interrupted(signal) : new ServiceError("download_failed");
      });
    if (
      !bytes.length ||
      bytes.length > maxScriptSize ||
      /^\s*</.test(Buffer.from(bytes.subarray(0, 128)).toString())
    )
      throw new ServiceError("download_failed");
    await writeFile(join(cwd, file), bytes, { flag: "wx", mode: 0o600, signal });
    await recheck?.();
    signal.throwIfAborted();
    progress("installing");
    const result = await runWithSignal(options.run, {
      command: executable,
      args,
      cwd,
      homeDir: options.system.homeDir,
      path: search.path,
      signal,
    });
    if (signal.aborted) throw interrupted(signal);
    if (result.exitCode !== 0) throw new ServiceError("install_failed");
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Verified vendor redirects only. Never let a CDN response choose another host.
const mirrors = new Map([
  ["https://chatgpt.com", "https://releases.openai.com"],
  ["https://claude.ai", "https://downloads.claude.ai"],
]);

export async function downloadScript(
  { url, signal, progress }: Parameters<Downloader>[0],
  request = fetch,
) {
  if (
    !builtins.some(
      (item) => item.script && (url === `${item.script}.ps1` || url === `${item.script}.sh`),
    )
  )
    throw new ServiceError("download_failed");
  const init = { signal, redirect: "manual", credentials: "omit" } as const;
  let response = await request(url, init);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new ServiceError("download_failed");
    const next = new URL(location, url);
    if (next.origin !== mirrors.get(new URL(url).origin) || next.username || next.password)
      throw new ServiceError("download_failed");
    response = await request(next, init);
  }
  if (
    response.status !== 200 ||
    !response.body ||
    response.headers.get("content-type")?.toLowerCase().includes("text/html")
  ) {
    await response.body?.cancel();
    throw new ServiceError("download_failed");
  }
  const total = Number(response.headers.get("content-length"));
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxScriptSize) throw new ServiceError("download_failed");
    chunks.push(chunk);
    if (total > 0) progress(Math.min(99, Math.floor((bytes * 100) / total)));
  }
  if (!bytes || (total > 0 && !response.headers.has("content-encoding") && total !== bytes))
    throw new ServiceError("download_failed");
  return Buffer.concat(chunks);
}
