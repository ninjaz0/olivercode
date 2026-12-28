import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { type RemoteRoute, ServiceError } from "@olivercode/contracts";
import { digest } from "./devices.ts";

export interface Interface {
  name: string;
  address: string;
  private: boolean;
  networkId: string;
}
export interface Foreground {
  alive: () => boolean;
  close: () => Promise<void>;
}
export interface Machine {
  interfaces: () => Promise<Interface[]>;
  read: (args: string[]) => Promise<unknown>;
  start: (args: string[]) => Promise<Foreground>;
}

const execute = promisify(execFile);
const loopback = "127.0.0.1";
export function failure(code: string): never {
  throw new ServiceError(code);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return failure("configuration_unknown");
  return value as Record<string, unknown>;
}
function optional(value: unknown) {
  return value == null ? {} : record(value);
}
function home(ip: string) {
  return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}
export async function interfaces(signal?: AbortSignal) {
  const result: Interface[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.internal || address.family !== "IPv4" || !home(address.address)) continue;
      result.push({ name, address: address.address, private: false, networkId: "" });
    }
  }
  // A private IP alone says nothing about a cafe's Wi-Fi. Fail closed without an OS profile.
  if (process.platform === "win32" && result.length) {
    const shell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const script = `$ErrorActionPreference='Stop'
   Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Private' } | ForEach-Object {
    $profile=$_
    Get-NetIPAddress -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 | ForEach-Object {
      [PSCustomObject]@{ip=$_.IPAddress;id=$profile.InstanceID;name=$profile.Name} | ConvertTo-Json -Compress
    }
   }`;
    try {
      const { stdout } = await execute(
        shell,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, timeout: 6000, maxBuffer: 65536, signal },
      );
      for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
        const profile = record(JSON.parse(line));
        const item = result.find((i) => i.address === profile.ip);
        if (item && profile.id && profile.name) {
          item.private = true;
          item.networkId = digest(line);
        }
      }
    } catch {
      return result.map((i) => ({ ...i, private: false }));
    }
  }
  return result;
}

function executable() {
  const candidates =
    process.platform === "win32"
      ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]
      : [
          "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
          "/opt/homebrew/bin/tailscale",
          "/usr/local/bin/tailscale",
          "/usr/bin/tailscale",
        ];
  return candidates.find((path) => existsSync(path)) ?? failure("tailscale_missing");
}
export function cli(path: () => string = executable, signal?: AbortSignal): Machine {
  return {
    interfaces: () => interfaces(signal),
    async read(args) {
      const file = path();
      try {
        const { stdout } = await execute(file, args, {
          timeout: 5000,
          signal,
          windowsHide: true,
          maxBuffer: 512 * 1024,
        });
        return JSON.parse(stdout) as unknown;
      } catch {
        return failure("tailscale_unavailable");
      }
    },
    async start(args) {
      // Foreground Serve belongs to this process's IPN bus session. Never reset shared mappings.
      const child = spawn(path(), args, { windowsHide: true, stdio: "ignore" });
      let alive = true;
      const ended = new Promise<void>((resolve) => {
        const end = () => {
          alive = false;
          resolve();
        };
        child.once("error", end);
        child.once("exit", end);
      });
      return {
        alive: () => alive,
        async close() {
          if (!alive) return;
          child.kill("SIGTERM");
          const timer = setTimeout(() => {
            if (alive) child.kill("SIGKILL");
          }, 1500);
          await ended;
          clearTimeout(timer);
        },
      };
    },
  };
}
const status = ["serve", "status", "--json"];
function configs(value: unknown) {
  const root = optional(value);
  return [root, ...Object.values(optional(root.Foreground)).map(record)];
}
function ports(config: Record<string, unknown>) {
  const result = new Set(Object.keys(optional(config.TCP)));
  for (const entry of Object.keys(optional(config.Web))) result.add(entry.split(":").at(-1) ?? "");
  return [...result].filter((p) => /^\d+$/.test(p));
}
function hasFunnel(config: Record<string, unknown>) {
  return Object.values(optional(config.AllowFunnel)).some(Boolean);
}
// Only describe the protocol, port and scope. Existing destinations may contain credentials.
function describe(config: Record<string, unknown>, index: number) {
  return ports(config).map((p) => {
    const handler = optional(optional(config.TCP)[p]);
    const protocol = handler.HTTPS ? "HTTPS" : handler.HTTP ? "HTTP" : "TCP";
    return `${protocol} ${p}${index ? " · 前台" : ""}${hasFunnel(config) ? " · 含公网转发" : ""}`;
  });
}
async function tailName(machine: Machine) {
  const info = record(await machine.read(["status", "--json", "--peers=false"]));
  const name = String(optional(info.Self).DNSName ?? "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (info.BackendState !== "Running" || !/^([a-z0-9-]+\.)+ts\.net$/.test(name))
    failure("tailscale_offline");
  return name;
}
function mapped(config: unknown, domain: string, target: string) {
  const [base, ...sessions] = configs(config);
  if (!base || [base, ...sessions].some(hasFunnel) || ports(base).includes("443")) return false;
  const matches = sessions.filter((s) => ports(s).includes("443"));
  const own = matches[0];
  if (!own || matches.length !== 1 || optional(optional(own.TCP)["443"]).HTTPS !== true)
    return false;
  const web = optional(optional(own.Web)[`${domain}:443`]);
  const handlers = optional(web.Handlers);
  const proxy = optional(handlers["/"]).Proxy;
  return Object.keys(handlers).length === 1 && (proxy === target || proxy === `${target}/`);
}
export interface Prepared {
  address: string;
  origin: string;
  commands: string[];
  existing: string[];
  blocked?: string;
  basis: string;
  tls?: { cert: Buffer; key: Buffer };
  start?: (signal: AbortSignal) => Promise<Foreground>;
  valid?: () => Promise<boolean>;
}
async function tail(machine: Machine, port: number): Promise<Prepared> {
  const name = await tailName(machine);
  const config = await machine.read(status);
  const all = configs(config);
  const target = `http://127.0.0.1:${port}`;
  const args = ["serve", "--https=443", target];
  const verify = async () => mapped(await machine.read(status), name, target);
  return {
    address: loopback,
    origin: `https://${name}`,
    commands: [["tailscale", ...args].join(" ")],
    existing: all.flatMap(describe),
    blocked: all.some(hasFunnel)
      ? "funnel_active"
      : all.some((sc) => ports(sc).includes("443"))
        ? "serve_busy"
        : undefined,
    basis: digest(JSON.stringify([name, config, port])),
    async start(signal) {
      signal.throwIfAborted();
      const child = await machine.start(args);
      try {
        const until = Date.now() + 6000;
        while (child.alive() && Date.now() < until && !signal.aborted) {
          if (await verify()) return child;
          await delay(200, undefined, { signal });
        }
        return failure("serve_failed");
      } catch {
        await child.close();
        return failure("serve_failed");
      }
    },
    valid: async () => (await tailName(machine)) === name && (await verify()),
  };
}
async function material(dir: string) {
  async function pem(file: string) {
    const path = join(dir, file);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024)
      failure("certificate_missing");
    return readFile(path);
  }
  try {
    if (!(await lstat(dir)).isDirectory()) failure("certificate_missing");
    return { cert: await pem("fullchain.pem"), key: await pem("privkey.pem") };
  } catch {
    return failure("certificate_missing");
  }
}
export async function prepare(
  route: RemoteRoute,
  machine: Machine,
  tlsDir: string,
): Promise<Prepared> {
  const { mode, port } = route;
  if (mode === "tailscale") return tail(machine, port);
  if (mode === "local")
    return {
      address: loopback,
      origin: `http://127.0.0.1:${port}`,
      commands: [],
      existing: [],
      basis: String(port),
    };
  const select = async () =>
    (await machine.interfaces()).find(
      (i) => i.address === route.address && i.private && i.networkId,
    );
  const item = await select();
  if (!item || !home(item.address)) failure("network_changed");
  const domain = route.domain?.trim().toLowerCase();
  if (
    !domain ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
  )
    failure("domain_required");
  const tls = await material(tlsDir);
  const basis = digest(
    JSON.stringify([item.networkId, item.address, port, domain, digest(tls.cert)]),
  );
  return {
    address: item.address,
    origin: `https://${domain}:${port}`,
    tls,
    commands: [],
    existing: [],
    basis,
    valid: async () => (await select())?.networkId === item.networkId,
  };
}
