import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DraftBody, DraftExchange, DraftResult } from "@olivercode/contracts";
import type { Store } from "./store.ts";

export interface SavedDraft {
  revision: number;
  updatedAt: number;
  body: DraftBody;
  files: [string, string][];
}

export function releaseAnswer(db: Store, taskId: string, entryId: string) {
  db.remove("drafts", JSON.stringify([taskId, `answer/${entryId}`]));
}
export function imageIds(body: DraftBody) {
  const ids = new Set<string>();
  if (body.kind === "composer") {
    for (const item of [body, ...body.stack, body.beforeEdit])
      for (const part of item?.parts ?? []) if ("mimeType" in part) ids.add(part.id);
  }
  return ids;
}

// Serialize image ownership changes with reads and GC. No I/O while SQLite is locked.
// Each file has exactly one owner (draft, part). A stash can refer to it more than once.
export function draftStorage(db: Store, data: string) {
  const folder = join(data, "draft-images");
  let pending = Promise.resolve();
  function exclusive<T>(action: () => Promise<T>) {
    const result = pending.then(action);
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function discard(names: Iterable<string>) {
    await Promise.all([...names].map((name) => unlink(join(folder, name)).catch(() => {})));
  }
  async function exchange({ key, taskId, write }: DraftExchange): Promise<DraftResult> {
    const id = JSON.stringify([taskId, key]);
    const old = db.get("drafts", id);
    const revision = old?.revision ?? 0;
    if (!write) {
      if (!old) return { type: "draft", revision };
      const images = [];
      for (const [id, name] of old.files) {
        try {
          images.push({ id, data: (await readFile(join(folder, name))).toString("base64") });
        } catch {
          /* Keep text recoverable even if a file was removed externally. */
        }
      }
      return { type: "draft", revision, body: old.body, updatedAt: old.updatedAt, images };
    }
    if (write.revision !== revision) return { type: "draft", revision, conflict: true };
    const files = new Map(old?.files);
    const next = new Map<string, string>();
    const created: string[] = [];
    const blobs = new Map(write.images.map((i) => [i.id, i.data]));
    try {
      if (blobs.size) await mkdir(folder, { recursive: true, mode: 0o700 });
      for (const key of imageIds(write.body)) {
        let name = files.get(key);
        if (name) files.delete(key);
        else {
          const blob = blobs.get(key);
          if (!blob) throw new Error("missing_image");
          name = randomUUID();
          await writeFile(join(folder, name), Buffer.from(blob, "base64"), {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          created.push(name);
        }
        next.set(key, name);
      }
      const result = db.transaction((): DraftResult => {
        if (taskId && !db.get("tasks", taskId)) throw new Error("task_deleted");
        if (key.startsWith("answer/")) {
          const e = db.get("entries", key.slice(7));
          if (e?.kind !== "question" || e.taskId !== taskId || e.question.status !== "pending")
            throw new Error("stale_request");
        }
        const current = db.get("drafts", id)?.revision ?? 0;
        if (current !== revision) return { type: "draft", revision: current, conflict: true };
        const updatedAt = Date.now();
        db.put(
          "drafts",
          id,
          { revision: revision + 1, updatedAt, body: write.body, files: [...next] },
          taskId,
        );
        return { type: "draft", revision: revision + 1, updatedAt };
      });
      await discard(result.conflict ? created : files.values());
      return result;
    } catch (error) {
      await discard(created);
      throw error;
    }
  }
  return {
    request: (input: DraftExchange) => exclusive(() => exchange(input)),
    cleanup: () =>
      exclusive(async () => {
        const names = await readdir(folder).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return [];
          throw e;
        });
        if (!names.length) return;
        const live = new Set(db.all("drafts").flatMap((d) => d.files.map((pair) => pair[1])));
        await discard(names.filter((name) => /^[0-9a-f-]{36}$/.test(name) && !live.has(name)));
      }),
  };
}
