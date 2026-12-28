import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { promisify } from "node:util";
import type {
  HealthReading,
  HealthSettings,
  HealthState,
  PowerState,
  Pressure,
} from "@olivercode/contracts";
import { recommendedTasks } from "@olivercode/contracts";

const run = promisify(execFile);
const MiB = 1024 ** 2;
export function pauseReason(options: HealthSettings, power: PowerState): HealthState["paused"] {
  if (options.preset === "off") return "off";
  if (options.pauseLocked && power.locked) return "locked";
  if (options.pauseBattery && power.battery) return "battery";
  if (options.pauseLow && power.battery && power.level !== undefined && power.level <= 20)
    return "low";
}
export function seconds(options: HealthSettings, active: boolean) {
  const preset =
    options.preset === "quiet" ? [60, 300] : options.preset === "frequent" ? [15, 60] : [30, 120];
  return active
    ? (options.activeSeconds ?? preset[0] ?? 30)
    : (options.idleSeconds ?? preset[1] ?? 120);
}
export function pressure(r: Omit<HealthReading, "warnings">): Pressure[] {
  const warnings: Pressure[] = [];
  if (r.available !== undefined && r.memory && r.available < Math.min(1024 * MiB, r.memory * 0.1))
    warnings.push("memory");
  if (r.cpu !== undefined && r.cpu >= 90) warnings.push("cpu");
  if (r.free !== undefined && r.free < 2048 * MiB) warnings.push("disk");
  if (r.ioMs !== undefined && r.ioMs >= 300) warnings.push("io");
  return warnings;
}
function counters() {
  let total = 0,
    idle = 0;
  for (const { times: t } of cpus()) {
    total += t.user + t.nice + t.sys + t.idle + t.irq;
    idle += t.idle;
  }
  return { total, idle };
}
async function linuxText(file: string) {
  return readFile(file, "utf8").catch(() => "");
}
// The system's free counter leaves out file caches it gives back on demand, so an
// idle Mac looks full. Count what Activity Monitor calls used memory instead.
export function macAvailable(report: string, memory: number) {
  const size = Number(/page size of (\d+) bytes/.exec(report)?.[1]);
  const pages = (label: string) =>
    Number(new RegExp(`^"?${label}"?: +(\\d+)\\.?$`, "m").exec(report)?.[1]);
  const used =
    pages("Pages wired down") +
    pages("Pages occupied by compressor") +
    Math.max(0, pages("Anonymous pages") - pages("Pages purgeable"));
  const available = memory - used * size;
  return Number.isSafeInteger(available) && available > 0 ? available : undefined;
}
async function memoryInfo(protect: boolean) {
  let memory = totalmem(),
    available = freemem();
  if (process.platform === "darwin") {
    const report = await run("/usr/bin/vm_stat", [], { timeout: 3000, env: { LC_ALL: "C" } }).catch(
      () => undefined,
    );
    available = (report && macAvailable(report.stdout, memory)) ?? available;
  }
  if (process.platform === "linux") {
    const mem = await linuxText("/proc/meminfo");
    const usable = /MemAvailable:\s+(\d+)/.exec(mem)?.[1];
    if (usable) available = Number(usable) * 1024;
    if (protect) {
      const max = Number(await linuxText("/sys/fs/cgroup/memory.max"));
      if (max > 0 && max < memory) {
        const current = await linuxText("/sys/fs/cgroup/memory.current");
        if (current && Number.isFinite(Number(current))) {
          memory = max;
          available = Math.max(0, Math.min(available, max - Number(current)));
        }
      }
    }
  }
  return { memory, available };
}
export function sampler(dir: string) {
  let prior: ReturnType<typeof counters> | undefined;
  return async (protect: boolean) => {
    const end = counters();
    const r: HealthReading = { at: Date.now(), ...(await memoryInfo(protect)), warnings: [] };
    if (prior && end.total > prior.total && end.idle >= prior.idle)
      r.cpu = Math.min(
        100,
        Math.max(0, Math.round(100 * (1 - (end.idle - prior.idle) / (end.total - prior.total)))),
      );
    prior = end;
    const start = performance.now();
    const fs = await statfs(dir).catch(() => undefined);
    if (fs) {
      r.free = Math.max(0, Math.floor(fs.bavail * fs.bsize));
      r.ioMs = Math.round(performance.now() - start);
    }
    r.warnings = pressure(r);
    return r;
  };
}
// Planning allowance for the adapter, AI and its working processes. No AI
// is started to estimate a prospective launch.
export async function capacity(protect: boolean) {
  const info = await memoryInfo(protect);
  return { ...info, recommended: recommendedTasks(info.memory), perTask: 1536 * MiB };
}
