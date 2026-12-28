import { freemem, totalmem } from "node:os";
import { catalog } from "../catalog.ts";
import { deny } from "../devices.ts";
import type { Backend } from "../protocol.ts";
import { type Capacity, inventory, version } from "./inventory.ts";

export async function capacity(
  backend: Backend,
  projectId: string,
  agentId: string,
  signal: AbortSignal,
): Promise<Capacity> {
  const target = (await catalog(backend.engine, backend.available)).get(projectId);
  const summary: Capacity = { type: "capacity", version: "unknown", load: 0 };
  if (!target?.view.agents.some((a) => a.agentId === agentId))
    return { ...summary, issue: "project" };
  await backend.beforeWrite({ projectDir: target.dir, workDir: target.dir, agentId });
  const data = await inventory(target.dir, signal);
  summary.version = version(data.files);
  const agents = await backend.engine.request({ type: "agents" });
  const list = await backend.engine.request({ type: "tasks" });
  if (agents.type !== "agents" || list.type !== "tasks") deny("unavailable");
  const resources = (await backend.resources?.()) ?? {
    memory: totalmem(),
    available: freemem(),
    parallel: 3,
  };
  const agent = agents.agents.find((a) => a.status.agentId === agentId);
  const busy = list.tasks.filter((t) =>
    ["running", "queued", "awaiting_approval", "awaiting_answer"].includes(t.state),
  );
  summary.load = busy.length;
  if (!agent?.status.installed || !["authenticated", "not_required"].includes(agent.status.login))
    summary.issue = "login";
  else if (
    agent.quota.kind === "known" &&
    agent.quota.pools.some((p) => p.meters.some((m) => (m.usedPercent ?? 0) >= 100))
  )
    summary.issue = "quota";
  else if (
    busy.some((t) => t.workDir === target.dir || t.projectDir === target.dir) ||
    busy.length >= resources.parallel
  )
    summary.issue = "busy";
  else if (resources.available / resources.memory <= 0.05) summary.issue = "memory";
  return summary;
}
