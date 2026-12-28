import type { EnginePort, Response } from "@olivercode/contracts";
import { type Action, issue } from "./model.ts";
import { words } from "./text.ts";

export type CopyOptions = Extract<Response, { type: "copy_options" }>;
export async function copyOptions(engine: EnginePort, projectDir: string) {
  const result = await engine.request({ type: "copy_options", projectDir });
  if (result.type !== "copy_options") throw new Error("invalid_response");
  return result;
}
export function copyReason(options: CopyOptions) {
  return words.copyReasons[options.reason ?? "unsupported"];
}

export function goalText(value: string) {
  const match = /^\/(?:目标|goal)(?:\s+([\s\S]*))?$/i.exec(value.trim());
  return match ? (match[1] ?? "").trim() : undefined;
}

// Keep old drafts with bare agent IDs readable. A pair identifies a specific
// model even if names repeat across accounts.
export const variant = (agentId: string, modelId?: string) =>
  modelId ? JSON.stringify([agentId, modelId]) : agentId;
export function participant(key: string): { agentId: string; modelId?: string } {
  if (key.startsWith("["))
    try {
      const pair: unknown = JSON.parse(key);
      if (Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === "string" && x))
        return { agentId: pair[0], modelId: pair[1] };
    } catch {}
  return { agentId: key };
}
type Create = Extract<Action, { type: "create" }>;
export async function launchBatch(
  engine: EnginePort,
  agents: string[],
  common: Omit<Create, "type" | "agentId" | "taskId" | "batchId">,
) {
  const ids = Array.from(new Set(agents));
  if (ids.length < 2) throw new Error("too_few_agents");
  const batchId = crypto.randomUUID();
  const jobs = ids.map((key) => ({ ...participant(key), taskId: crypto.randomUUID() }));
  const results = await Promise.allSettled(
    jobs.map((job) =>
      issue(engine, {
        ...common,
        ...job,
        type: "create",
        batchId,
        copy: common.copy ?? {},
        title: common.title ?? Array.from(common.text.trim()).slice(0, 80).join(""),
      }),
    ),
  );
  const started: string[] = [],
    failed: string[] = [];
  jobs.forEach((job, i) => {
    const r = results[i];
    if (r?.status === "fulfilled" && r.value.status !== "conflict") started.push(job.taskId);
    else failed.push(variant(job.agentId, job.modelId));
  });
  return { started, failed };
}
