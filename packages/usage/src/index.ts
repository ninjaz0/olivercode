import { DatabaseSync } from "node:sqlite";
import type {
  HistoryPreview,
  Quota,
  Service,
  UsageApi,
  UsageFilter,
  UsageSettings,
} from "@olivercode/contracts";

export { createBalances } from "./balances.ts";

// Descriptions, never expanded into paths. There is deliberately no permission or scan method.
export function historyPreviews(): HistoryPreview[] {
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
}

export function createUsage(file: string): Service<typeof UsageApi> & { pruned(): void } {
  const listeners = new Set<() => void>();
  return {
    handlers: {
      async catalog() {
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          const since = db.prepare("SELECT min(at) AS at FROM usage_turns").get()?.at;
          const rows = db
            .prepare(`SELECT DISTINCT agent, model FROM usage_hours
            WHERE tokens IS NOT NULL ORDER BY agent, model`)
            .all();
          return {
            since: typeof since === "number" ? since : undefined,
            models: rows.map(({ agent, model }) => ({
              agentId: String(agent),
              modelId: model ? String(model) : undefined,
            })),
          };
        } finally {
          db.close();
        }
      },
      async preview() {
        return historyPreviews();
      },
    },
    subscribe(listener) {
      const notify = () => listener({ type: "pruned" });
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    pruned() {
      for (const notify of listeners) notify();
    },
    async close() {
      listeners.clear();
    },
  };
}

// One predicate for the per-task count and time series. No user text in SQL.
// The hourly roll-up cannot attribute an unreported turn to a particular model.
export function selection(filter?: UsageFilter) {
  const args: string[] = [];
  const predicates: string[] = [];
  if (filter?.excludedAgents?.length) {
    args.push(JSON.stringify(filter.excludedAgents));
    predicates.push("t.agent NOT IN (SELECT value FROM json_each(?))");
  }
  if (filter?.models) {
    args.push(
      JSON.stringify(filter.models.map(({ agentId, modelId }) => [agentId, modelId ?? ""])),
    );
    predicates.push(`(t.agent, coalesce(CASE WHEN p.turn IS NULL THEN t.model ELSE p.model END, ''))
       IN (SELECT value->>0, value->>1 FROM json_each(?))`);
  }
  const sql = predicates.length ? ` AND ${predicates.join(" AND ")}` : "";
  return {
    args,
    sql,
    hourly: !filter?.models,
    hours: sql.replaceAll("t.agent", "p.agent"),
    complete: filter?.models ? "LEFT JOIN usage_parts p ON t.id=p.turn" : "",
  };
}

export function retentionCutoff(days: UsageSettings["keepDays"], now: number) {
  // Never discard a partial UTC hour or leave a stale hourly subtotal.
  return days ? Math.floor((now - days * 86400000) / 3600000) * 3600000 : 0;
}

// Each batch owns whole hours. A cancellation can only leave an unprocessed suffix.
export function pruneHours(db: DatabaseSync, before: number) {
  if (!before) return 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const at = db
      .prepare("SELECT at FROM usage_turns WHERE at<? ORDER BY at LIMIT 1 OFFSET 255")
      .get(before)?.at;
    const end =
      typeof at === "number" ? Math.min(before, (Math.floor(at / 3600000) + 1) * 3600000) : before;
    db.prepare("DELETE FROM usage_parts WHERE turn IN (SELECT id FROM usage_turns WHERE at<?)").run(
      end,
    );
    db.prepare("DELETE FROM usage_hours WHERE at<?").run(end);
    const result = db.prepare("DELETE FROM usage_turns WHERE at<?").run(end);
    db.exec("COMMIT");
    return Number(result.changes);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// When the provider splits credit by model, another model's balance
// cannot authorize a paid continuation. Shared windows still apply.
export function continuationQuota(quota: Quota, modelId?: string): Quota {
  if (quota.kind !== "known" || !quota.pools.some((p) => p.modelIds?.length)) return quota;
  if (!modelId || !quota.pools.some((p) => p.modelIds?.includes(modelId)))
    return { kind: "unknown" };
  return {
    ...quota,
    pools: quota.pools.filter((p) => !p.modelIds?.length || p.modelIds.includes(modelId)),
  };
}

const delays = [2, 5, 15];
export function nextQuotaCheck(attempt: number, now: number) {
  const minutes = delays[attempt];
  return minutes ? { attempt: attempt + 1, at: now + minutes * 60_000 } : undefined;
}
