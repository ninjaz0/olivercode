import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { ServiceError, type SetupAgent } from "@olivercode/contracts";
import { vendors } from "../../agents/src/vendors/index.ts";
import { installPlan } from "./install.ts";
import { builtin, type SystemInfo } from "./programs.ts";
import { registry } from "./registry.ts";

export type VersionReader = (url: string, signal: AbortSignal) => Promise<string>;
const packages = new Map<string, string>([
  ["codex", "@openai/codex"],
  ["claude", "@anthropic-ai/claude-code"],
  ["buddy", "@tencent-ai/codebuddy-code"],
  ["qwen", "@qwen-code/qwen-code"],
  ["kimi", "@moonshot-ai/kimi-code"],
  ["copilot", "@github/copilot"],
  ["grok", "@xai-official/grok"],
  ["opencode", "opencode-ai"],
] as const);

const feeds = new Map<string, string>(
  [...packages].map(([id, pkg]) => [id, `https://registry.npmjs.org/${pkg}/latest`] as const),
);
const version = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
export const readLatest: VersionReader = async (url, signal) => {
  if (![...feeds.values()].includes(url)) throw new ServiceError("unknown_source");
  const response = await fetch(url, { signal, redirect: "error", credentials: "omit" });
  if (!response.ok || !response.body) throw new ServiceError("check_failed");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > 1024 * 1024) throw new ServiceError("check_failed");
    chunks.push(part);
  }
  const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8")).version;
  if (typeof v !== "string" || !version.test(v)) throw new ServiceError("check_failed");
  return v;
};

export async function fingerprint(info: SetupAgent) {
  if (!info.path || info.pathChosen || !info.version) return;
  try {
    const file = await realpath(info.path);
    const s = await stat(file, { bigint: true });
    if (!s.isFile()) return;
    const hash = createHash("sha256").update(
      JSON.stringify([
        info.driverId,
        info.path,
        file,
        info.version,
        String(s.dev),
        String(s.ino),
        String(s.size),
        String(s.mtimeNs),
      ]),
    );
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
  } catch {
    return;
  }
}
function newer(latest: string, current: string) {
  const b = current.split(".").map(Number);
  for (const [i, a] of latest.split(".").map(Number).entries())
    if (a !== b[i]) return a > (b[i] ?? 0);
  return false;
}

// Pure metadata check. Never invoke --version, the installer or any agent from here.
export async function checkVersion(
  agent: SetupAgent,
  system: SystemInfo,
  read: VersionReader | undefined,
  signal: AbortSignal,
  receipt?: string,
  busy = false,
): Promise<SetupAgent> {
  const latestPin = agent.registryVersions?.[0];
  if (latestPin) {
    const available = latestPin !== agent.version;
    return {
      ...agent,
      latestVersion: latestPin,
      update: {
        owner: "registry",
        state: available ? "available" : "current",
        checkedAt: Date.now(),
        source: "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
        canUpdate: available && !busy && agent.enabled && agent.state === "ready",
      },
    };
  }
  const driver = agent.driverId ?? agent.agentId;
  const source = feeds.get(driver);
  const vendor = vendors.find((v) => v.id === driver);
  const snapshot = registry.find((i) => i.id === vendor?.registryId);
  const own = !!receipt && receipt === (await fingerprint(agent));
  const installer = builtin(driver)?.script ? installPlan(driver, system) : undefined;
  const command = installer ? [installer.source, installer.command].join("\n") : undefined;
  let latestVersion: string | undefined;
  let state: NonNullable<SetupAgent["update"]>["state"] = "unknown";
  try {
    const latest = source && read ? await read(source, signal) : snapshot?.version;
    if (latest && version.test(latest) && agent.version && version.test(agent.version)) {
      latestVersion = latest;
      state = newer(latest, agent.version) ? "available" : "current";
    }
  } catch {
    state = "failed";
  }
  return {
    ...agent,
    latestVersion,
    update: {
      checkedAt: Date.now(),
      source:
        source ??
        (snapshot
          ? "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json"
          : vendor?.homepage),
      owner: own ? "vendor" : "unknown",
      command:
        command ??
        (packages.has(driver) && latestVersion
          ? `npm install -g ${packages.get(driver)}@${latestVersion}`
          : undefined),
      state,
      canUpdate: !!installer && own && state === "available" && !busy && agent.enabled,
    },
  };
}
