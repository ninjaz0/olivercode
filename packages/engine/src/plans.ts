import { randomUUID } from "node:crypto";
import type { Approval, Entry, Task } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

// Commands, opaque tools and permission escalations can also write. Only
// explicit single-purpose reads can be put to the user in a restricted turn.
function needsDenial(request: Approval) {
  if (!["read", "search", "web"].includes(request.toolKind ?? "")) return true;
  if (request.command || request.diffs.length || request.rawInputTruncated) return true;
  if (!request.rawInput) return false;
  try {
    const data: unknown = JSON.parse(request.rawInput);
    return (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).some(
        (k) =>
          ![
            "file_path",
            "path",
            "limit",
            "offset",
            "query",
            "pattern",
            "url",
            "glob",
            "type",
          ].includes(k),
      )
    );
  } catch {
    return true;
  }
}

export function restrictedApproval(request: Approval): Approval {
  const options = request.options.filter(
    (o) =>
      (o.kind === "allow_once" || o.kind === "reject_once") &&
      request.options.filter((other) => other.optionId === o.optionId).length === 1,
  );
  if (!needsDenial(request) && options.some((o) => o.kind === "allow_once"))
    return { ...request, options };

  const option = options.find((o) => o.kind === "reject_once");
  return {
    ...request,
    automatic: true,
    status: option ? "answered" : "cancelled",
    selected: option?.optionId,
  };
}

function lastAnswer(entries: Entry[]) {
  const chunks: string[] = [];
  let id: string | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.kind === "usage" || e?.kind === "cursor" || e?.kind === "plan") continue;
    if (e?.kind !== "message" || e.role !== "assistant") {
      if (chunks.length) break;
      continue;
    }
    if (chunks.length && id !== e.messageId) break;
    id = e.messageId;
    chunks.push(e.text);
  }
  return chunks.reverse().join("").trim();
}

export function readyPlan(ledger: Ledger, task: Task, entries: Entry[], proposal?: string) {
  const current = entries.filter((e) => e.turnId === task.turnId);
  const plan = current.findLast(
    (e): e is Extract<Entry, { kind: "plan" }> =>
      e.kind === "plan" && !e.removed && !!e.markdown?.trim(),
  );
  const markdown = proposal?.trim() || plan?.markdown || lastAnswer(current);
  if (!markdown) return;
  if (plan && plan.markdown?.trim() === markdown.trim()) return plan.entryId;
  const entryId = plan?.entryId ?? randomUUID();
  ledger.saveEntry({
    taskId: task.taskId,
    turnId: task.turnId,
    entryId,
    at: Date.now(),
    kind: "plan",
    steps: plan?.steps ?? [],
    planId: plan?.planId,
    markdown,
  });
  return entryId;
}

export function requirePlan(ledger: Ledger, task: Task, entryId: string) {
  const entry = ledger.db.get("entries", entryId);
  if (
    task.state !== "completed" ||
    task.planReady !== entryId ||
    entry?.kind !== "plan" ||
    task.taskId !== entry.taskId ||
    entry.turnId !== task.turnId ||
    !entry.markdown?.trim() ||
    entry.removed
  )
    throw new Error("stale_plan");
  return entry.markdown;
}
