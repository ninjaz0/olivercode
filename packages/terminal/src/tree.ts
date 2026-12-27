import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ServiceError } from "@olivercode/contracts";
import type { StopJob } from "../../launcher/job.ts";

export const systemTool = (name: string) =>
  win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
const exec = promisify(execFile);
const failed = () => new ServiceError("tree_termination_failed");

function signal(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw e;
  }
}

async function processes() {
  const { stdout } = await exec("/bin/ps", ["-ax", "-o", "pid=,ppid=,stat="], {
    timeout: 3000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const parents = new Map<number, number>();
  for (const line of stdout.trim().split("\n")) {
    const [pid, ppid, state] = line.trim().split(/\s+/);
    if (pid && ppid && !state?.startsWith("Z")) parents.set(Number(pid), Number(ppid));
  }
  return parents;
}

// Interactive job control gives foreground pipelines and background jobs their own groups.
// Freeze known parents first and repeat until none can create a new descendant.
async function unixTree(pid: number, exited: () => boolean) {
  if (exited() || !signal(pid, "SIGSTOP")) return;
  const owned = new Set([pid]);
  try {
    while (true) {
      const parents = await processes();
      let added = false;
      for (const [child, parent] of parents) {
        if (child <= 1 || child === process.pid || !owned.has(parent) || owned.has(child)) continue;
        if (signal(child, "SIGSTOP")) {
          owned.add(child);
          added = true;
        }
      }
      if (!added) break;
    }
  } finally {
    for (const child of [...owned].reverse()) {
      if (child !== pid || !exited()) signal(child, "SIGKILL");
    }
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    if ([...owned].every((child) => !signal(child, 0))) return;
    if (attempt % 5 === 4) {
      const live = await processes();
      if ([...owned].every((child) => !live.has(child))) return;
    }
    await delay(25);
  }
  throw failed();
}

export async function endTree(
  pid: number,
  exited: () => boolean,
  exit: Promise<void>,
  stopJob?: StopJob,
) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw failed();
  if (exited()) return;
  if (process.platform === "win32") {
    try {
      if (stopJob) await stopJob(pid);
      else
        await exec(systemTool("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          timeout: 5000,
        });
    } catch {
      if (!exited()) throw failed();
    }
  } else await unixTree(pid, exited);
  if (!exited()) {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        exit,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(failed()), 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
