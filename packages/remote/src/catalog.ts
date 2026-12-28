import { basename } from "node:path";
import type { EnginePort, RemoteProject } from "@olivercode/contracts";
import { deny, digest } from "./devices.ts";
import { clean } from "./project.ts";

export function projectTag(dir: string) {
  return { projectId: digest(dir).slice(0, 20), name: clean(basename(dir) || dir.slice(0, 1)) };
}
export async function catalog(
  engine: EnginePort,
  available?: (dir: string, agentId: string) => boolean,
) {
  const projects = await engine.request({ type: "projects" });
  const agents = await engine.request({ type: "agents" });
  if (projects.type !== "projects" || agents.type !== "agents") deny("unavailable");
  const result = new Map<string, { dir: string; view: RemoteProject }>();
  for (const p of projects.projects) {
    if (!p.trusted || p.missing || p.recoveryPending) continue;
    const tag = projectTag(p.projectDir);
    const choices = agents.agents.flatMap(({ status: s }) =>
      s.installed === false ||
      s.login === "unauthenticated" ||
      available?.(p.projectDir, s.agentId) === false
        ? []
        : [
            {
              agentId: s.agentId,
              name: clean(s.name || s.agentId),
              auto: !!s.capabilities.autoReview,
            },
          ],
    );
    if (choices.length)
      result.set(tag.projectId, { dir: p.projectDir, view: { ...tag, agents: choices } });
  }
  return result;
}
export async function usage(engine: EnginePort) {
  const agents = await engine.request({ type: "agents" });
  if (agents.type !== "agents") deny("unavailable");
  return {
    type: "usage" as const,
    meters: agents.agents.flatMap(({ status, quota }) =>
      quota.kind === "known"
        ? quota.pools.flatMap((p) =>
            p.meters.flatMap((m) =>
              m.usedPercent == null
                ? []
                : [
                    {
                      id: digest(JSON.stringify([status.agentId, p.poolId, m.meterId])),
                      agentId: status.agentId,
                      label: clean(m.label || p.label || ""),
                      usedPercent: m.usedPercent,
                      resetsAt: m.resetsAt ?? undefined,
                    },
                  ],
            ),
          )
        : [],
    ),
  };
}
