import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { HealthCheck, HealthItem, HealthTask } from "@olivercode/contracts";

export type Owned = Pick<HealthTask, "taskId" | "turnId"> & { pid: number };
export type Check = HealthCheck & { pid: number; stop(): Promise<void> };
type Owner = Owned | Check;
type Row = { pid: number; parent: number; memory: number; cpu?: number };
const run = promisify(execFile);
const limits = { timeout: 10_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 };

function childrenOf(parents: Map<number, number>, roots: number[]) {
  const children = new Map<number, number[]>();
  for (const [pid, parent] of parents) {
    const list = children.get(parent) ?? [];
    children.set(parent, list);
    list.push(pid);
  }
  const keys = new Map(roots.map((pid) => [pid, pid]));
  for (const [pid, root] of keys)
    for (const child of children.get(pid) ?? [])
      if (child > 1 && !keys.has(child)) keys.set(child, root);
  return keys;
}

// Only when the detail sheet opens. Discover parent relationships without
// command lines, then read memory only for the active roots and descendants.
async function readRows(roots: number[]): Promise<Row[]> {
  const windows = process.platform === "win32";
  let output: string;
  if (windows) {
    const exe = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    // No cmdlet here. Finding one makes PowerShell scan every installed module
    // first, which takes far longer than the query itself.
    const script =
      "foreach($p in ([wmisearcher]'SELECT ProcessId,ParentProcessId,WorkingSetSize FROM Win32_Process').Get()){[Console]::Out.WriteLine([string]$p.ProcessId+' '+$p.ParentProcessId+' '+$p.WorkingSetSize)}";
    output = (
      await run(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], limits)
    ).stdout;
  } else {
    const ps = async (args: string[]) =>
      (await run("/bin/ps", args, { ...limits, env: { LC_ALL: "C" } })).stdout;
    const parents = new Map<number, number>();
    for (const m of (await ps(["-ax", "-o", "pid=,ppid="])).matchAll(/^ *(\d+) +(\d+) *$/gm))
      parents.set(Number(m[1]), Number(m[2]));
    const pids = [...childrenOf(parents, roots).keys()];
    output = await ps(["-p", pids.join(","), "-o", "pid=,ppid=,rss=,%cpu="]);
  }
  const rows: Row[] = [];
  for (const line of output.trim().split(/\r?\n/)) {
    const [pid, parent, memory, cpu] = line.trim().split(/\s+/).map(Number);
    if (pid && parent !== undefined && memory !== undefined && Number.isSafeInteger(memory))
      rows.push({ pid, parent, memory: windows ? memory : memory * 1024, cpu });
  }
  return rows;
}

function same(a: Owner, b: Owner) {
  return (
    a.pid === b.pid &&
    ("checkId" in a
      ? "checkId" in b && a.checkId === b.checkId
      : "turnId" in b && a.taskId === b.taskId && a.turnId === b.turnId)
  );
}
export async function taskReadings(owned: () => Owner[], read = readRows): Promise<HealthItem[]> {
  const list = owned().filter((o) => Number.isSafeInteger(o.pid) && o.pid > 1);
  if (!list.length) return [];
  const roots = list.map((o) => o.pid);
  const rows = await read(roots).catch(() => []);
  const parents = new Map(rows.map((r) => [r.pid, r.parent]));
  // A child belonging to a second tracked root must never count twice.
  const keys = childrenOf(
    parents,
    roots.filter((pid) => parents.has(pid)),
  );
  const totals = new Map<number, { memory: number; cpu?: number; children: number }>();
  for (const row of rows) {
    const root = keys.get(row.pid);
    if (!root) continue;
    const total = totals.get(root) ?? { memory: 0, children: 0 };
    total.memory += row.memory;
    if (row.pid !== root) total.children++;
    if (row.cpu !== undefined && Number.isFinite(row.cpu)) total.cpu = (total.cpu ?? 0) + row.cpu;
    totals.set(root, total);
  }
  const current = owned();
  const items: HealthItem[] = [];
  for (const o of list) {
    if (!current.some((c) => same(c, o))) continue;
    const totalsForRoot = totals.get(o.pid);
    if (totalsForRoot?.cpu !== undefined)
      totalsForRoot.cpu = Math.round(totalsForRoot.cpu * 10) / 10;
    if ("checkId" in o) {
      const { pid: _, stop: __, ...item } = o;
      items.push({ ...item, ...totalsForRoot });
    } else items.push({ taskId: o.taskId, turnId: o.turnId, ...totalsForRoot });
  }
  return items.sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0));
}
