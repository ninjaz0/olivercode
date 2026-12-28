import { randomUUID } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import { Task, Turn } from "@olivercode/contracts";
import { canonical } from "@olivercode/snapshots";
import type { Ledger } from "./ledger.ts";
import { missingPath } from "./paths.ts";
import { firstSentence } from "./store.ts";

// Structural match for setup's ImportConversation. The engine never opens
// the source files and does not need vendor-specific session formats.
export interface ImportedConversation {
  sourceId: string;
  agentId: string;
  projectDir: string;
  messages: readonly { role: "user" | "assistant"; text: string; at: number }[];
}
export async function saveHistory(
  ledger: Ledger,
  input: ImportedConversation,
  peer?: { taskId: string; deviceId: string; signal: AbortSignal },
): Promise<"imported" | "duplicate"> {
  const { db } = ledger;
  const { sourceId, agentId, messages } = input;
  if (
    !sourceId ||
    !agentId ||
    !isAbsolute(input.projectDir) ||
    /[\r\n\0]/.test(input.projectDir) ||
    !messages.length
  )
    throw new Error("invalid_history");
  if (db.get("imports", sourceId)) return "duplicate";
  let projectDir = normalize(input.projectDir);
  let missing = false;
  try {
    projectDir = await canonical(projectDir);
  } catch (error) {
    if ((error as Error).message === "invalid_root") throw error;
    projectDir = await missingPath(projectDir);
    missing = true;
  }
  const taskId = peer?.taskId ?? randomUUID();
  const turns: { turn: Turn; messages: ImportedConversation["messages"][number][] }[] = [];
  let createdAt = Infinity,
    updatedAt = 0;
  for (const msg of messages) {
    if (!["user", "assistant"].includes(msg.role) || !msg.text.trim())
      throw new Error("invalid_history");
    createdAt = Math.min(createdAt, msg.at);
    updatedAt = Math.max(updatedAt, msg.at);
    let row = turns.at(-1);
    if (!row || msg.role === "user") {
      row = {
        turn: Turn.parse({
          turnId: randomUUID(),
          taskId,
          state: "completed",
          startedAt: msg.at,
          endedAt: msg.at,
          undone: false,
          skipped: [],
        }),
        messages: [],
      };
      turns.push(row);
    }
    row.turn.startedAt = Math.min(row.turn.startedAt, msg.at);
    row.turn.endedAt = Math.max(row.turn.endedAt ?? 0, msg.at);
    row.messages.push(msg);
  }
  const last = turns.at(-1)?.turn;
  const task = Task.parse({
    taskId,
    peerDevice: peer?.deviceId,
    turnId: last?.turnId,
    agentId,
    projectDir,
    workDir: projectDir,
    folderMissing: missing,
    title: firstSentence(messages.find((m) => m.role === "user")?.text ?? messages[0]?.text ?? ""),
    state: "completed",
    createdAt,
    updatedAt,
    startedAt: last?.startedAt,
    endedAt: last?.endedAt,
    quota: { kind: "unknown" },
  });
  return db.transaction(() => {
    // Different import requests can finish resolving the same folder together.
    if (db.get("imports", sourceId)) return "duplicate";
    peer?.signal.throwIfAborted();
    if (peer && (missing || projectDir !== input.projectDir || db.get("tasks", taskId)))
      throw new Error("invalid_history");
    db.put("imports", sourceId, true);
    ledger.saveProject({
      ...ledger.project(projectDir),
      missing,
      ...(peer ? { trusted: true } : {}),
    });
    ledger.saveTask(task, updatedAt);
    db.put("contexts", taskId, "history", taskId);
    for (const { turn, messages } of turns) {
      // History has no executable intent, external session ID or snapshots.
      ledger.saveTurn({ turn, plan: { text: "" } });
      for (const { text, role, at } of messages)
        ledger.saveEntry({
          taskId,
          turnId: turn.turnId,
          entryId: randomUUID(),
          kind: "message",
          role,
          text,
          at,
        });
    }
    return "imported";
  });
}
