import { isAbsolute } from "node:path";
import type { Attachment, EngineQuery, Response } from "@olivercode/contracts";
import { canonical } from "@olivercode/snapshots";
import { checkMessage } from "./input.ts";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import { inside } from "./permission.ts";

type History = Extract<Response, { type: "prompt_history" }>;

export async function promptHistory(
  ledger: Ledger,
  q: Extract<EngineQuery, { type: "prompt_history" }>,
): Promise<History> {
  const { db } = ledger;
  const limit = q.limit ?? 20;
  const ids = db.prompts(q.taskId, q.beforeEntryId, limit + 1);
  const items: History["items"] = [];
  let bytes = 0;
  let more = ids.length > limit;
  for (const id of ids.slice(0, limit)) {
    const entry = db.get("entries", id);
    if (entry?.kind !== "message") continue;
    const { taskId, entryId, at, text } = entry;
    const task = db.get("tasks", taskId);
    if (!task) continue;
    const root = task.workDir;
    const attachments: Attachment[] = [];
    let unavailable = 0;
    const trusted = () => !!ledger.project(root).trusted;
    for (const attachment of entry.attachments ?? []) {
      try {
        // Older databases may predate today's per-message bounds.
        checkMessage({ attachments: [...attachments, attachment] });
      } catch {
        unavailable++;
        continue;
      }
      if (attachment.type === "image") {
        attachments.push(attachment);
        continue;
      }
      // External file grants were scoped to the original send. Do not even
      // probe those paths. Relative references must still point inside the root.
      try {
        if (
          !isAbsolute(attachment.path) &&
          trusted() &&
          pathKey(await canonical(root)) === pathKey(root) &&
          (await inside(root, attachment.path, true))
        ) {
          attachments.push(attachment);
          continue;
        }
      } catch {
        /* Disconnected folders and replaced paths require reselection. */
      }
      unavailable++;
    }
    if (
      entry.attachments?.some((a) => a.type === "file") &&
      (db.get("tasks", taskId)?.workDir !== root || !db.get("entries", id))
    )
      continue;
    if (!trusted()) {
      for (let i = attachments.length - 1; i >= 0; i--)
        if (attachments[i]?.type === "file") {
          attachments.splice(i, 1);
          unavailable++;
        }
    }
    const size = attachments.reduce(
      (total, a) => total + (a.type === "image" ? a.data.length : 0),
      Buffer.byteLength(text),
    );
    if (items.length && bytes + size > 2 * 1024 * 1024) {
      more = true;
      break;
    }
    items.push({ taskId, entryId, at, text, attachments, unavailable });
    bytes += size;
  }
  return { type: q.type, items, nextBeforeEntryId: more ? items.at(-1)?.entryId : undefined };
}
