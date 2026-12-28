import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { systemTool } from "./tree.ts";

export type Listener = { pid: number; port: number; family: 4 | 6 };
export type Inventory = { parents: Map<number, number>; listeners: Listener[] };

function add(rows: Listener[], pid: number, endpoint: string, ipv6 = false) {
  const split = endpoint.lastIndexOf(":");
  const host = endpoint.slice(0, split).replace(/^\[|\]$/g, "");
  const port = Number(endpoint.slice(split + 1));
  if (
    !["127.0.0.1", "0.0.0.0", "::", "::1", "*"].includes(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isSafeInteger(pid) ||
    pid < 0
  )
    return;
  rows.push({ pid, port, family: ipv6 || host.includes(":") ? 6 : 4 });
}

// A listening TCP row has a zero peer. Avoid matching a localized state name.
export function windowsListeners(raw: string) {
  const rows: Listener[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const [protocol, endpoint, peer] = fields;
    if (protocol !== "TCP" || !endpoint || !peer || !/^(?:0\.0\.0\.0|\[::\]):0$/.test(peer))
      continue;
    add(rows, Number(fields.at(-1)), endpoint);
  }
  return rows;
}
export function unixListeners(raw: string) {
  const rows: Listener[] = [];
  let pid = 0;
  let ipv6 = false;
  for (const line of raw.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("t")) ipv6 = line === "tIPv6";
    else if (line.startsWith("n")) add(rows, pid, line.slice(1), ipv6);
    else if (line.startsWith("LISTEN")) {
      const endpoint = line.split(/\s+/)[3];
      if (endpoint) add(rows, Number(/pid=(\d+)/.exec(line)?.[1] ?? 0), endpoint);
    }
  }
  return rows;
}

const exec = promisify(execFile);
async function read(file: string, args: string[]) {
  try {
    const { stdout } = await exec(file, args, {
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return "";
  }
}
async function processes() {
  const raw =
    process.platform === "win32"
      ? await read(systemTool("WindowsPowerShell\\v1.0\\powershell.exe"), [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          // No cmdlet here. Finding one makes PowerShell scan every installed
          // module first, which takes far longer than the query itself.
          "foreach($p in ([wmisearcher]'SELECT ProcessId,ParentProcessId FROM Win32_Process').Get()){[Console]::Out.WriteLine([string]$p.ProcessId+' '+$p.ParentProcessId)}",
        ])
      : await read("/bin/ps", ["-ax", "-o", "pid=,ppid="]);
  const parents = new Map<number, number>();
  for (const line of raw.split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (pid && parent) parents.set(pid, parent);
  }
  return parents;
}
async function ports() {
  if (process.platform === "win32")
    return windowsListeners(await read(systemTool("netstat.exe"), ["-ano"]));
  const lsof = ["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"].find(existsSync);
  return unixListeners(
    lsof
      ? await read(lsof, ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpnt"])
      : await read(existsSync("/usr/bin/ss") ? "/usr/bin/ss" : "/usr/sbin/ss", ["-Hlntp"]),
  );
}

// Listing every process starts PowerShell on Windows. The same listeners keep
// the same parents, so only do that again when a listener changes.
export function processTable(read = { ports, processes }) {
  let known: { key: string; parents: Map<number, number> } | undefined;
  return async (fresh: boolean): Promise<Inventory> => {
    const listeners = await read.ports();
    const key = JSON.stringify(listeners.map((l) => [l.pid, l.port, l.family]).sort());
    if (!fresh && known?.key === key) return { parents: known.parents, listeners };
    const parents = await read.processes();
    // An empty list is a failed query. Ask again next time instead of keeping it.
    known = parents.size ? { key, parents } : undefined;
    return { parents, listeners };
  };
}
const inventory = processTable();

let recent: { at: number; value: Promise<Inventory> } | undefined;
// Share one OS snapshot across panes. A stop request always bypasses the cache.
export function listeners(fresh = false) {
  if (fresh || !recent || Date.now() - recent.at > 1200)
    recent = { at: Date.now(), value: inventory(fresh) };
  return recent.value;
}

export function belongs(pid: number, root: number, parents: Map<number, number>) {
  if (root <= 1 || !Number.isSafeInteger(root)) return false;
  for (let depth = 0; pid > 1 && depth < 64; depth++) {
    if (pid === root) return true;
    pid = parents.get(pid) ?? 0;
  }
  return false;
}
