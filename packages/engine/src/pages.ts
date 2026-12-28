import type { DatabaseSync } from "node:sqlite";
import type { Conversation, Entry, Query, Task, Turn } from "@olivercode/contracts";

type Page = NonNullable<Extract<Query, { type: "conversation" }>["page"]>;
const prompt = "json_extract(body,'$.role')='user'";
const attention =
  "(json_extract(body,'$.question.status')='pending' OR json_extract(body,'$.approval.status')='pending')";
export const pageSchema = `
 CREATE INDEX IF NOT EXISTS prompts_by_task ON records(owner) WHERE bucket='entries' AND ${prompt};
 CREATE INDEX IF NOT EXISTS waiting_by_task ON records(owner) WHERE bucket='entries' AND ${attention};
 CREATE INDEX IF NOT EXISTS parts_by_message ON records(owner,json_extract(body,'$.turnId'),
    json_extract(body,'$.role'),json_extract(body,'$.messageId'))
    WHERE bucket='entries' AND json_extract(body,'$.messageId') IS NOT NULL;
 CREATE INDEX IF NOT EXISTS search_by_task ON search_text(task);`;

// Keep rowid private. Public cursors are stable entry IDs, verified against the task.
// Walk the covering index first. Do not decode a pile of large bodies to decide what fits.
export function pages(db: DatabaseSync) {
  const scope = "bucket='entries' AND owner=?";
  const locate = db.prepare(`SELECT rowid FROM records WHERE ${scope} AND id=?`);
  const get = db.prepare("SELECT body FROM records WHERE rowid=?");
  const turn = db.prepare(
    "SELECT json_extract(body,'$.turn') AS body FROM records WHERE bucket='turns' AND owner=? AND id=?",
  );
  const attentionRows = db.prepare(
    `SELECT body FROM records INDEXED BY waiting_by_task WHERE ${scope} AND ${attention}`,
  );
  const first = db.prepare(
    `SELECT json_extract(body,'$.text') AS text FROM records INDEXED BY prompts_by_task WHERE ${scope} AND ${prompt} ORDER BY rowid LIMIT 1`,
  );
  function direction(reverse: boolean) {
    const op = reverse ? "<" : ">",
      order = reverse ? "DESC" : "ASC";
    return {
      ask: db.prepare(
        `SELECT rowid,id FROM records INDEXED BY prompts_by_task WHERE ${scope} AND ${prompt} AND rowid${op}? ORDER BY rowid ${order} LIMIT 1`,
      ),
      walk: db.prepare(
        `SELECT rowid,octet_length(body) AS size FROM records INDEXED BY records_owner WHERE ${scope} AND rowid${op}? ORDER BY rowid ${order} LIMIT ?`,
      ),
      exists: db.prepare(
        `SELECT 1 FROM records INDEXED BY records_owner WHERE ${scope} AND rowid${op}? LIMIT 1`,
      ),
    };
  }
  const up = direction(true),
    down = direction(false);
  return (task: Task, page: Page): Pick<Conversation, "entries" | "turns" | "page"> => {
    const { taskId } = task;
    const { cursor, direction, limit, byteLimit = 512 * 1024 } = page;
    const end = Number.MAX_SAFE_INTEGER;
    let position = cursor ? Number(locate.get(taskId, cursor)?.rowid) : end;
    if (!position) throw new Error("invalid_cursor");
    let target = direction === "around" ? cursor : undefined;
    if (direction === "previous" || direction === "next" || direction === "last") {
      const found = (direction === "next" ? down : up).ask.get(taskId, position);
      if (found) {
        target = String(found.id);
        position = Number(found.rowid);
      }
    }
    const ids: number[] = [];
    let bytes = 0;
    function take(reverse: boolean, at: number, count: number) {
      if (!count) return;
      for (const row of (reverse ? up : down).walk.iterate(taskId, at, count)) {
        const size = Number(row.size);
        if (ids.length && bytes + size > byteLimit) break;
        bytes += size;
        ids.push(Number(row.rowid));
      }
    }
    if (target) {
      take(true, position + 1, 1);
      take(true, position, Math.floor((limit - 1) / 2));
      take(false, position, limit - ids.length);
    } else take(direction !== "after", position, limit);
    ids.sort((a, b) => a - b);
    const entries: Entry[] = ids.map((id) => JSON.parse(String(get.get(id)?.body)));
    const turns: Turn[] = [];
    for (const id of new Set([...entries.map((e) => e.turnId), task.turnId])) {
      const row = turn.get(taskId, id);
      if (row) turns.push(JSON.parse(String(row.body)));
    }
    const pinned: Entry[] = [];
    if (!direction && !cursor) {
      for (const row of attentionRows.all(taskId)) pinned.push(JSON.parse(String(row.body)));
      if (task.planReady) {
        const plan = locate.get(taskId, task.planReady);
        if (plan) pinned.push(JSON.parse(String(get.get(Number(plan.rowid))?.body)));
      }
    }
    const older = !!up.exists.get(taskId, ids[0] ?? position);
    const newer = !!down.exists.get(taskId, ids.at(-1) ?? position);
    const firstPrompt = older && !direction ? first.get(taskId)?.text : undefined;
    return {
      entries,
      turns,
      page: {
        older,
        newer,
        target,
        firstPrompt: typeof firstPrompt === "string" ? firstPrompt : undefined,
        pinned: pinned.filter((e) => !entries.some((x) => x.entryId === e.entryId)),
      },
    };
  };
}

// The search index combines ACP chunks. Translate a hit back to its actual
// chunk, including when the search term crosses the boundary between pages.
export function taskSearch(db: DatabaseSync) {
  const search = db.prepare(
    "SELECT id,content,stream FROM search_text WHERE task=? AND bucket='entries' ORDER BY rowid",
  );
  const chunks = db.prepare(`SELECT id,json_extract(body,'$.text') AS text FROM records
    WHERE bucket='entries' AND json_extract(body,'$.messageId') IS NOT NULL
    AND owner=? AND json_extract(body,'$.turnId')=? AND json_extract(body,'$.role')=?
    AND json_extract(body,'$.messageId')=? ORDER BY rowid`);
  return (taskId: string, text: string) => {
    const needle = text.toLowerCase();
    const result: { entryId: string; count: number }[] = [];
    if (!needle) return result;
    for (const row of search.iterate(taskId)) {
      const content = String(row.content).toLowerCase();
      let pos = content.indexOf(needle);
      if (pos < 0) continue;
      function until(entryId: string, end: number) {
        let count = 0;
        while (pos >= 0 && pos < end) {
          count++;
          pos = content.indexOf(needle, pos + needle.length);
        }
        if (count) result.push({ entryId, count });
      }
      if (typeof row.stream !== "string") until(String(row.id), content.length);
      else {
        const [, turnId, role, messageId] = JSON.parse(row.stream);
        let offset = 0;
        for (const chunk of chunks.iterate(taskId, turnId, role, messageId)) {
          offset += String(chunk.text).toLowerCase().length;
          until(String(chunk.id), offset);
          if (pos < 0) break;
        }
      }
    }
    return result;
  };
}
