import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export type StopJob = (pid: number) => Promise<void>;

// Only the source checkout and the local dist build may lack a compiler.
// In the shipped worker, fail closed even if someone removes the executable.
export function launcher() {
  if (process.platform !== "win32") return;
  const dir = import.meta.dirname;
  const source = import.meta.filename.endsWith(".ts");
  const file = join(source ? join(dir, "dist", process.arch) : dir, "oc-launch.exe");
  if (existsSync(file)) return file;
  if (!source && basename(dir) !== "dist") throw new Error("missing_windows_launcher");
}

// Microsoft CRT quoting. A batch plan has already escaped cmd metacharacters.
export function windowsWord(value: string) {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
}

export function windowsJob(file: string, args: string[] | string) {
  const exe = launcher();
  if (!exe) return;
  const event = `Local\\OliverCode-${randomUUID()}`;
  // Utility processes belong to the desktop. A standalone CLI owns its own jobs.
  const host = "parentPort" in process && process.parentPort ? process.ppid : 0;
  const tail = typeof args === "string" ? args : args.map(windowsWord).join(" ");
  const command = [process.pid, host, event, "--", windowsWord(file), tail].join(" ");
  const stop: StopJob = async (pid) => {
    await exec(exe, ["--stop", String(pid), event], { windowsHide: true, timeout: 5000 });
  };
  return { file: exe, args: command, stop };
}
