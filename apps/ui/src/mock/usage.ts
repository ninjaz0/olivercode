import type { Task, UsageAmount, UsageReport } from "@olivercode/contracts";
import { times, type UsageQuery } from "../pages/usage/series.ts";

const empty = (): UsageAmount => ({ input: 0, output: 0, cached: 0 });
const models = [
  ["codex", "gpt-6.3-astra", "GPT-6.3 Astra", 8, 40, 0.4, 92],
  ["claude", "claude-opus-5-6", "Opus 5.6", 4, 20, 0.2, 88],
  ["claude", "claude-sonnet-5-5", "Sonnet 5.5", 2, 10, 0.1, 90],
  ["codex", "gpt-6.1-sol", "GPT-6.1 Sol", 2, 10, 0.1, 85],
  ["anti", "gemini-4-neon", "Gemini 4 Neon", undefined, undefined, undefined, 71],
] as const;

function add(total: UsageAmount, amount: UsageAmount) {
  total.input += amount.input;
  total.cached += amount.cached;
  total.output += amount.output;
  if (amount.cost !== undefined) total.cost = (total.cost ?? 0) + amount.cost;
}

export function quotaCheckMock(scene: string): Partial<Task> | undefined {
  if (scene !== "usel") return;
  const scenario = new URLSearchParams(globalThis.location?.search).get("usage");
  if (scenario === "retry")
    return { autoResume: true, quotaRetry: { attempt: 2, at: Date.now() + 5 * 60000 } };
  if (scenario === "insufficient") return { quotaNotice: "insufficient" };
}

export function usageMock(
  q: UsageQuery,
  scene: string,
  params = new URLSearchParams(globalThis.location?.search),
) {
  const state = params.get("usage");
  if (state === "error") throw new Error("mock_usage_failed");
  const result: UsageReport & { type: "usage" } = {
    type: "usage",
    total: empty(),
    unknownTurns: 0,
    completedTasks: 0,
    unpriced: false,
    buckets: [],
    models: [],
    prices: { asOf: "2026-12-28", exchangeDate: "2026-12-25", cnyPerUsd: 6.7004 },
  };
  if (state === "first" || scene === "empty") return result;
  result.since = Math.max(0, q.from - 86400000);
  if (state === "empty") return result;
  if (state === "unknown") {
    result.unknownTurns = 3;
    result.buckets.push({ at: q.from, agents: [], unknownTurns: 3 });
    return result;
  }
  const partial = state === "partial";
  const list = (state === "unpriced" ? models.slice(-1) : models.slice(0, partial ? 5 : 4)).filter(
    ([id, model]) =>
      !q.filter?.excludedAgents?.includes(id) &&
      (!q.filter?.models || q.filter.models.some((m) => m.agentId === id && m.modelId === model)),
  );
  if (!list.length) return result;
  result.unpriced = list.some((m) => m[3] === undefined);
  result.models = list.map(([agentId, modelId, name]) => ({
    agentId,
    modelId,
    name,
    amount: empty(),
  }));
  for (const at of times(q)) {
    const agents = new Map<string, UsageAmount>();
    const date = new Date(at);
    const hourly = q.bucket === "hour";
    if (hourly && (date.getHours() < 7 || date.getHours() > 22)) continue;
    for (const [i, [agentId, , , base, out, read, hit]] of list.entries()) {
      const seed = at / (hourly ? 3600000 : 86400000) + i * 43;
      const input = Math.round(
        ((1.1 + Math.sin(seed * 32.13)) * (hourly ? 12000 : 180000)) / (i + 1),
      );
      const cached = Math.round((input * hit) / 100);
      const output = Math.round(input / 25);
      const amount: UsageAmount = { input, cached, output };
      if (base !== undefined) {
        amount.cost = ((input - cached) * base + cached * read + output * out) / 1e6;
        if (!partial) result.cacheSaved = (result.cacheSaved ?? 0) + (cached * (base - read)) / 1e6;
      }
      const model = result.models[i];
      if (model) add(model.amount, amount);
      const agent = agents.get(agentId) ?? empty();
      add(agent, amount);
      agents.set(agentId, agent);
      add(result.total, amount);
    }
    result.buckets.push({
      at,
      agents: Array.from(agents, ([agentId, amount]) => ({ agentId, amount })),
    });
    result.completedTasks += hourly ? 1 : 3 + (date.getDate() % 6);
  }
  if (partial && result.buckets[0]) {
    result.buckets[0].unknownTurns = 2;
    result.unknownTurns = 2;
  }
  return result;
}

export function usageService(
  params: URLSearchParams,
): import("@olivercode/contracts").AppClient["usage"] {
  return {
    async catalog() {
      if (params.get("usage") === "error") throw new Error("mock_usage_failed");
      if (params.get("usage") === "first") return { models: [] };
      return {
        models: models
          .slice(0, params.get("usage") === "partial" ? 5 : 4)
          .map(([agentId, modelId]) => ({ agentId, modelId })),
        since: +new Date(new Date().getFullYear() - 1, 5, 10),
      };
    },
    async preview() {
      return [
        {
          source: "codex",
          enabled: false,
          folders: ["~/.codex/sessions", "~/.codex/archived_sessions"],
          fields: ["time", "model", "input", "read", "write", "output"],
        },
        {
          source: "claude",
          enabled: false,
          folders: ["~/.claude/projects"],
          fields: ["time", "model", "input", "read", "write", "output"],
        },
      ];
    },
    subscribe() {
      return () => {};
    },
  };
}
