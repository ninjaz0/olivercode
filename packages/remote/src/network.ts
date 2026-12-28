import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { endianness, networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { digest } from "./devices.ts";

export interface Interface {
  name: string;
  address: string;
  private: boolean;
  public?: boolean;
  networkId: string;
}
type Address = { name: string; address: string; netmask: string };
type Gateway = { address?: string; name?: string; ip: string; mac: string; profile?: string };
export function home(ip: string) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}

function subnet(address: string, netmask: string) {
  const mask = netmask.split(".").map(Number);
  return address
    .split(".")
    .map((s, i) => Number(s) & (mask[i] ?? 0))
    .join(".");
}
function fingerprint(a: Address, g: Gateway) {
  if (!isIPv4(g.ip) || !isIPv4(a.netmask)) return;
  const prefix = subnet(a.address, a.netmask);
  if (prefix !== subnet(g.ip, a.netmask)) return;
  const pieces = g.mac.toLowerCase().split(/[:-]/);
  if (pieces.length !== 6 || !pieces.every((b) => /^[a-f0-9]{1,2}$/.test(b))) return;
  const mac = pieces.map((b) => b.padStart(2, "0")).join("");
  if (mac === "000000000000" || Number.parseInt(mac.slice(0, 2), 16) & 1) return;
  return digest(JSON.stringify([mac, prefix, a.netmask]));
}
// Hardware addresses and gateway names never leave this module. A private IP alone
// cannot establish that this is the network the user confirmed.
export function identify(addresses: Address[], gateways: Gateway[]): Interface[] {
  return addresses
    .filter((a) => home(a.address))
    .map((a) => {
      const routes = gateways.filter((g) => (g.name ? g.name === a.name : g.address === a.address));
      // Never inherit trust from whichever of two default gateways happened to be listed first.
      const g = routes.length === 1 ? routes[0] : undefined;
      return {
        name: a.name,
        address: a.address,
        private: g?.profile === "Private",
        public: g?.profile === "Public",
        networkId: (g && fingerprint(a, g)) || "",
      };
    });
}
export function linuxGateways(routes: string, arp: string, order = endianness()): Gateway[] {
  const entries = arp.split("\n").map((line) => line.trim().split(/\s+/));
  const result: Gateway[] = [];
  for (const line of routes.split("\n")) {
    const [name, dest, via, flags, , , , mask] = line.trim().split(/\s+/);
    if (
      !name ||
      dest !== "00000000" ||
      mask !== "00000000" ||
      !via ||
      !flags ||
      !/^[0-9a-f]{8}$/i.test(via) ||
      (parseInt(flags, 16) & 3) !== 3
    )
      continue;
    const bytes = Buffer.from(via, "hex");
    const ip = [...(order === "LE" ? bytes.reverse() : bytes)].join(".");
    const row = entries.find(
      ([addr, , state, , , iface]) => addr === ip && iface === name && (Number(state) & 2) !== 0,
    );
    if (row?.[3]) result.push({ name, ip, mac: row[3] });
  }
  return result;
}

type Read = (file: string, args: string[]) => Promise<string>;
export async function macGateways(read: Read): Promise<Gateway[]> {
  const routes = await read("/usr/sbin/netstat", ["-rn", "-f", "inet"]);
  const result: Gateway[] = [];
  for (const line of routes.split("\n")) {
    const [dest, ip, flags, name] = line.trim().split(/\s+/);
    if (
      dest !== "default" ||
      !ip ||
      !isIPv4(ip) ||
      !flags?.includes("G") ||
      !name ||
      !/^[\w.:-]+$/.test(name)
    )
      continue;
    const row = await read("/usr/sbin/arp", ["-n", "-i", name, ip]).catch(() => "");
    const match = /\(([^)]+)\) at ([\da-f:]+) on (\S+)/i.exec(row);
    if (match?.[1] === ip && match[2] && match[3] === name)
      result.push({ name, ip, mac: match[2] });
  }
  return result;
}
export async function windowsGateways(read: Read): Promise<Gateway[]> {
  const shell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script = `$ErrorActionPreference='Stop'
  Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | ForEach-Object {
    $idx=$_.InterfaceIndex
    $via=$_.NextHop
    $p=Get-NetConnectionProfile -InterfaceIndex $idx -ErrorAction SilentlyContinue | Select-Object -First 1
    $gw=Get-NetNeighbor -InterfaceIndex $idx -IPAddress $via -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($p -and $gw -and $gw.State -notin @('Unreachable','Incomplete')) {
      Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | ForEach-Object {
        [PSCustomObject]@{address=$_.IPAddress;ip=$via;mac=$gw.LinkLayerAddress;profile=$p.NetworkCategory.ToString()} | ConvertTo-Json -Compress
      }
    }
  }`;
  const stdout = await read(shell, ["-NoProfile", "-NonInteractive", "-Command", script]);
  const result: Gateway[] = [];
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    const { address, ip, mac, profile } = JSON.parse(line);
    if (
      typeof address === "string" &&
      typeof ip === "string" &&
      typeof mac === "string" &&
      (profile === "Public" || profile === "Private")
    )
      result.push({ address, ip, mac, profile });
  }
  return result;
}
const execute = promisify(execFile);
export async function interfaces(signal?: AbortSignal) {
  const addresses: Address[] = [];
  for (const [name, items] of Object.entries(networkInterfaces())) {
    for (const a of items ?? [])
      if (!a.internal && a.family === "IPv4" && home(a.address))
        addresses.push({ name, address: a.address, netmask: a.netmask });
  }
  if (!addresses.length) return [];
  const read: Read = async (file, args) =>
    (
      await execute(file, args, {
        timeout: 6000,
        signal,
        windowsHide: true,
        maxBuffer: 256 * 1024,
        env: { ...process.env, LC_ALL: "C" },
      })
    ).stdout;
  try {
    if (process.platform === "win32") return identify(addresses, await windowsGateways(read));
    if (process.platform === "darwin") return identify(addresses, await macGateways(read));
    if (process.platform === "linux")
      return identify(
        addresses,
        linuxGateways(
          await readFile("/proc/net/route", "utf8"),
          await readFile("/proc/net/arp", "utf8"),
        ),
      );
  } catch {
    // No active probes or fallback based on the subnet alone.
  }
  return identify(addresses, []);
}
