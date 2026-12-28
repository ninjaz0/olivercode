import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  AgentStatus,
  type Attachment,
  type EngineCommand as Command,
  type Cursor,
  EngineEvent,
  type Entry,
  type Group,
  Project,
  type QueuedMessage,
  type Quota,
  type Receipt,
  type Report,
  type SearchHit,
  Task,
  Turn,
} from "@olivercode/contracts";
import type { Journal } from "@olivercode/snapshots";
import type { CopyRecord } from "./copies.ts";
import type { Notice } from "./delegates.ts";
import type { SavedDraft } from "./drafts.ts";
import { helperSchema, helperStore } from "./helperStore.ts";
import { pageSchema, pages, taskSearch } from "./pages.ts";
import { backfillUsage, type Measurements, usageSchema, usageStore } from "./usage.ts";
export interface Status {
  status: AgentStatus;
  quota: Quota;
}
export interface Plan {
  // Imported history never has an executable command.
  commandId?: string;
  text: string;
  sessionId?: string;
  // Also protect history copied into a new session (side question, fork or fallback).
  sourceSession?: string;
  challenge?: string;
  approved?: string;
  cursor?: Cursor;
  fallbackText?: string;
  omitted?: string[];
  attachments?: Attachment[];
  seedId?: string;
  seedFolder?: string;
  compact?: boolean;
  // Never replay an interrupted automatic compact or the message it released.
  restartAction?: "compact" | "delivery" | "resume";
  report?: Report;
  goalId?: string;
  acceptedAs?: string;
  suggest?: boolean;
  snoozedEntryId?: string;
  rebuilt?: boolean;
  automatic?: boolean;
  quotaChecked?: boolean;
  quotaProbe?: string;
  quotaCancelled?: boolean;
  readNotice?: boolean;
  notices?: Notice[];
  noticeOrigin?: string;
  awaitingPrompt?: boolean;
  assignment?: boolean;
  appSource?: string;
  appOutput?: import("@olivercode/mcp").OutputFields;
}
export interface TurnRecord {
  turn: Turn;
  plan: Plan;
  measurements?: Measurements;
  changes?: { path: string; additions?: number; deletions?: number }[];
  seedDirs?: string[];
  summary?: Task["summary"];
  undoStack?: Journal[];
  lastApplied?: { id: string; previous?: Journal };
}
// A question or approval keeps the whole batch restricted. A batch containing
// only results continues the original work, but still counts as an automatic wake.
export function limitedNotice({ turn, plan }: TurnRecord) {
  return (
    !!turn.helperNotice &&
    (!!plan.readNotice || !plan.notices?.length || plan.notices.some((n) => !!n.entryId))
  );
}
interface Records {
  smallJobs: import("./text-jobs.ts").JobMeter;
  smallLimits: number;
  settlement: { days: number };
  backupMisses: { count: number; at: number; maxBytes: number };
  drafts: SavedDraft;
  copies: CopyRecord;
  imports: true;
  seedClaims: { taskId: string; seedId: string };
  seedReleases: { seedId: string };
  rewinds: { commandId: string; direction: "finish" | "rollback" };
  contexts: "clear" | "history";
  sideArchives: true;
  goals: { id: string; unchanged: boolean; report?: Report };
  branches: { sessionId: string; cursor: Cursor };
  queues: QueuedMessage[];
  groups: Group;
  tasks: Task;
  turns: TurnRecord;
  appPages: import("@olivercode/contracts").ToolDocument;
  entries: Entry;
  agents: Status;
  projects: Project;
  snapshotReleases: string[];
  resumes: [string, string, string?][];
  commands: { command: Command; receipt: Receipt };
  retired: { digest: string; receipt: Receipt };
}
type WithoutEnvelope<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
type NewEvent = WithoutEnvelope<EngineEvent>;
export type StoredStep =
  | Extract<Entry, { kind: "tool" }>
  | (Extract<Entry, { kind: "message" }> & { role: "thought" | "assistant" });
export interface Store {
  reply(taskId: string, entryId: string): string;
  pages: ReturnType<typeof pages>;
  helpers: ReturnType<typeof helperStore>;
  smallJobs(from: number, to: number): Records["smallJobs"][];
  usage: ReturnType<typeof usageStore>;
  stepPage(
    source: "entries" | "events",
    after: number,
    limit: number,
    steps?: boolean,
    previews?: boolean,
  ): { position: number; step?: StoredStep }[];
  removePreview(entry: Extract<StoredStep, { kind: "message" }>): void;
  replaceStepEvent(seq: number, step: StoredStep): void;
  get<K extends keyof Records>(bucket: K, id: string): Records[K] | undefined;
  all<K extends keyof Records>(bucket: K, owner?: string): Records[K][];
  put<K extends keyof Records>(bucket: K, id: string, record: Records[K], owner?: string): void;
  transaction<T>(action: () => T): T;
  publish(data: NewEvent): void;
  replay(after: number, limit: number): EngineEvent[];
  eventRange(): { firstSeq: number; latestSeq: number };
  remove(bucket: keyof Records, id: string): void;
  search(text: string, limit: number, offset?: number, projectDir?: string): SearchHit[];
  find(taskId: string, text: string): { entryId: string; count: number }[];
  prompts(owner: string | undefined, before: string | undefined, limit: number): string[];
  history(taskId: string, offset: number, full?: boolean): { role: string; text: string }[];
  deleteTask(id: string): void;
  releaseMemory(): void;
  close(): void;
}

const migrations = [
  `CREATE TABLE records (
    bucket TEXT NOT NULL, id TEXT NOT NULL, owner TEXT, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY(bucket,id)
 );
 CREATE INDEX records_owner ON records(bucket,owner);`,
  `CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL CHECK(json_valid(body)));`,
  `UPDATE records SET owner=json_extract(body,'$.receipt.taskId') WHERE bucket='commands';
   UPDATE records SET body=json_remove(json_set(body, '$.undoStack', json_array(json_extract(body,'$.undo')), '$.turn.canRedo',json('true')), '$.undo')
   WHERE bucket='turns' AND json_extract(body,'$.turn.undone')=1 AND json_type(body,'$.undo')='object';`,
  `CREATE INDEX IF NOT EXISTS records_kind ON records(bucket);`,
  `DROP TRIGGER IF EXISTS clear_search;
    DROP TABLE IF EXISTS search_text;
    CREATE TABLE search_text(
      bucket TEXT NOT NULL, id TEXT NOT NULL, task TEXT NOT NULL,
      content TEXT NOT NULL, stamp INTEGER NOT NULL, stream TEXT UNIQUE, PRIMARY KEY(bucket,id)
    );
    CREATE INDEX IF NOT EXISTS search_time ON search_text(stamp);
    CREATE TRIGGER IF NOT EXISTS clear_search AFTER DELETE ON records
      BEGIN DELETE FROM search_text WHERE bucket=old.bucket AND id=old.id; END;
    INSERT OR REPLACE INTO search_text
    SELECT bucket,id,coalesce(owner,id),
      coalesce(json_extract(body,'$.title'),json_extract(body,'$.text'),json_extract(body,'$.question.message'),json_extract(body,'$.approval.title'),''),
      coalesce(json_extract(body,'$.at'),json_extract(body,'$.updatedAt'),0),
      CASE WHEN json_extract(body,'$.messageId') IS NOT NULL THEN
        json_array(owner,json_extract(body,'$.turnId'),json_extract(body,'$.role'),json_extract(body,'$.messageId')) END
      FROM records WHERE bucket='tasks' OR (bucket='entries' AND json_extract(body,'$.kind') IN ('message','question','approval','tool'))
      ORDER BY rowid ON CONFLICT(stream) DO UPDATE SET content=content||excluded.content;`,
  usageSchema,
  pageSchema,
  helperSchema,
] as const;
// The maintenance service supplements this historical migration with plans and goals.
export const rebuildSearch = migrations[4] + pageSchema;
export function firstSentence(text: string) {
  const trimmed = text.trim();
  return Array.from(trimmed.split(/[。！？!?\r\n]|\.(?=\s|$)/u, 1)[0] || trimmed)
    .slice(0, 80)
    .join("");
}
export function digest(command: Command | QueuedMessage) {
  const json = JSON.stringify(command, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(json).digest("hex");
}
function decode(row: Record<string, unknown>) {
  if (typeof row.body !== "string") throw new Error("invalid_data");
  return JSON.parse(row.body);
}

// All mutations are synchronous, including appending events to the replay log.
// Notify observers only after COMMIT. Never await or start processes inside a transaction.
export function sqlite(
  path: string,
  notify: (event: EngineEvent) => void,
  eventLimit = 10000,
): Store {
  const db = new DatabaseSync(path, { timeout: 5000 });
  let outgoing: EngineEvent[] | undefined;
  function transaction<T>(action: () => T) {
    if (outgoing) throw new Error("nested_transaction");
    db.exec("BEGIN IMMEDIATE");
    const messages: EngineEvent[] = [];
    outgoing = messages;
    let result: T;
    try {
      result = action();
      if (result instanceof Promise) throw new Error("async_transaction");
      const last = messages.at(-1);
      if (last && last.seq > eventLimit)
        db.prepare("DELETE FROM events WHERE seq<=?").run(last.seq - eventLimit);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      outgoing = undefined;
    }
    for (const event of messages) notify(event);
    return result;
  }
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    transaction(() => {
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (version > migrations.length) throw new Error("database_too_new");
      // The helpers development branch also shipped a v7, with helper tables
      // in place of the four page indexes. Repair it inside the same upgrade.
      if (
        version === 7 &&
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='helper_dispatches'")
          .get()
      )
        db.exec(pageSchema);
      migrations.forEach((sql, i) => {
        if (version <= i) db.exec(`${sql} PRAGMA user_version=${i + 1};`);
      });
      if (version < 4) {
        const update = db.prepare("UPDATE records SET body=? WHERE bucket=? AND id=?");
        const firstUser = db.prepare(`SELECT json_extract(body,'$.text') AS text FROM records
          WHERE bucket='entries' AND owner=? AND json_extract(body,'$.role')='user' ORDER BY rowid LIMIT 1`);
        for (const row of db
          .prepare(
            "SELECT bucket,id,body FROM records WHERE bucket IN ('tasks','turns','projects','agents')",
          )
          .all()) {
          const old = decode(row);
          if (row.bucket === "tasks" && !old.title) {
            const text = firstUser.get(String(row.id))?.text;
            if (typeof text === "string") old.title = firstSentence(text);
          }
          if (row.bucket === "tasks") {
            const stored = db
              .prepare("SELECT body FROM records WHERE bucket='turns' AND id=?")
              .get(old.turnId);
            if (stored) {
              const { turn } = decode(stored);
              old.startedAt = turn.startedAt;
              old.endedAt = turn.endedAt;
            }
            db.prepare("UPDATE search_text SET content=? WHERE bucket='tasks' AND id=?").run(
              old.title ?? "",
              String(row.id),
            );
          }
          const next =
            row.bucket === "projects"
              ? Project.parse(old)
              : row.bucket === "agents"
                ? { ...old, status: AgentStatus.parse(old.status) }
                : row.bucket === "tasks"
                  ? Task.parse(old)
                  : { ...old, turn: Turn.parse(old.turn) };
          update.run(JSON.stringify(next), String(row.bucket), String(row.id));
        }
      }
      if (version < 6) backfillUsage(db);
      db.prepare("DELETE FROM events WHERE seq<=(SELECT MAX(seq) FROM events)-?").run(eventLimit);
    });
  } catch (e) {
    db.close();
    throw e;
  }
  const select = db.prepare("SELECT body FROM records WHERE bucket=? AND id=?");
  const list = db.prepare("SELECT body FROM records WHERE bucket=? ORDER BY rowid");
  const owned = db.prepare("SELECT body FROM records WHERE bucket=? AND owner=? ORDER BY rowid");
  const save = db.prepare(
    "INSERT INTO records(bucket,id,body,owner) VALUES(?,?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET body=excluded.body,owner=excluded.owner",
  );
  // ACP chunks keep their own entry IDs for replay, but form a single
  // searchable string anchored to the first chunk of the same message.
  const index = db.prepare(
    "INSERT OR REPLACE INTO search_text VALUES(?,?,?,?,?,?) ON CONFLICT(stream) DO UPDATE SET content=content||excluded.content",
  );
  const forgetThought = db.prepare(
    "DELETE FROM search_text WHERE bucket='entries' AND (id=? OR stream=?)",
  );
  const lookup = db.prepare(`SELECT task, CASE WHEN bucket='entries' THEN id END AS entry,
      stamp, substr(content,max(1,instr(lower(content),lower(?))-32),112) AS snippet,
      (SELECT content FROM search_text WHERE bucket='tasks' AND id=s.task) AS title
      FROM search_text AS s WHERE instr(lower(content),lower(?))>0
      ORDER BY stamp DESC,rowid DESC LIMIT ?`);
  // App search deliberately excludes thoughts, approvals and reset or undone history.
  const appLookup = db.prepare(`SELECT s.task, CASE WHEN s.bucket='entries' THEN s.id END AS entry,
      s.stamp, substr(s.content,max(1,instr(lower(s.content),lower(?))-32),112) AS snippet,
      substr(json_extract(task.body,'$.title'),1,240) AS title
      FROM search_text s JOIN records task ON task.bucket='tasks' AND task.id=s.task
      LEFT JOIN records e ON e.bucket='entries' AND s.bucket='entries' AND s.id=e.id
      LEFT JOIN records t ON t.bucket='turns' AND t.id=json_extract(e.body,'$.turnId')
      WHERE json_extract(task.body,'$.projectDir')=? AND json_extract(task.body,'$.sideOf') IS NULL
        AND json_extract(task.body,'$.delegate') IS NULL AND instr(lower(s.content),lower(?))>0
        AND (s.bucket='tasks' OR (json_extract(e.body,'$.role') IN ('user','assistant','steering')
          AND json_extract(t.body,'$.turn.undone')=0 AND coalesce(json_array_length(t.body,'$.turn.undonePaths'),0)=0
          AND e.rowid>coalesce((SELECT max(rowid) FROM records WHERE owner=s.task AND bucket='entries'
            AND json_extract(body,'$.divider')='context_cleared'),0)))
      ORDER BY s.stamp DESC,s.rowid DESC LIMIT ? OFFSET ?`);
  // Match the original user input, never the handoff/prompt stored in plan.text.
  // Cloned and imported turns have no executable command. Keyset paging also
  // avoids collecting all the older images into memory.
  const history = db.prepare(`SELECT e.id FROM records e
    JOIN records t ON t.bucket='turns' AND t.id=json_extract(e.body,'$.turnId') AND t.owner=e.owner
    JOIN records c ON c.bucket='commands' AND c.id=json_extract(t.body,'$.plan.commandId')
    JOIN records task ON task.bucket='tasks' AND task.id=e.owner
    WHERE e.bucket='entries' AND (? IS NULL OR e.owner=?)
      AND e.rowid < CASE WHEN ? IS NULL THEN 9223372036854775807
        ELSE (SELECT rowid FROM records WHERE bucket='entries' AND id=? AND (? IS NULL OR owner=?)) END
      AND json_extract(e.body,'$.kind')='message'
      AND (json_extract(e.body,'$.role')='steering' OR
        (json_extract(e.body,'$.role')='user'
         AND json_extract(t.body,'$.plan.assignment') IS NOT 1
         AND json_extract(t.body,'$.plan.goalId') IS NULL
         AND json_extract(t.body,'$.plan.automatic') IS NOT 1
         AND json_extract(c.body,'$.command.type') IN ('create','send','ask_side','continue','fork')
         AND json_extract(c.body,'$.command.text')=json_extract(e.body,'$.text')
         AND (json_extract(task.body,'$.scheduleId') IS NULL OR
           (json_extract(c.body,'$.command.type')='send' AND
             (json_extract(c.body,'$.command.report') IS NULL OR json_extract(c.body,'$.command.settings') IS NULL)))))
    ORDER BY e.rowid DESC LIMIT ?`);
  const append = db.prepare("INSERT INTO events(body) VALUES(?)");
  const replay = db.prepare("SELECT seq,body FROM events WHERE seq>? ORDER BY seq LIMIT ?");
  // Limit *scanned* rows, including non-tools. A filter in WHERE would scan
  // an unbounded number of messages in one turn of the event loop.
  const stepPages = {
    entries: db.prepare(`SELECT rowid AS position,
      CASE WHEN (? AND (json_extract(body, '$.kind')='tool' OR json_extract(body,'$.role')='thought')) OR
        (? AND json_extract(body,'$.role')='assistant' AND json_type(body,'$.visual')='object') THEN body END AS step
      FROM records WHERE bucket='entries' AND rowid>? ORDER BY rowid LIMIT ?`),
    events: db.prepare(`SELECT seq AS position,
      CASE WHEN (? AND (json_extract(body, '$.entry.kind')='tool' OR json_extract(body,'$.entry.role')='thought')) OR
        (? AND json_extract(body,'$.entry.role')='assistant' AND json_type(body,'$.entry.visual')='object') THEN json_extract(body, '$.entry') END AS step
      FROM events WHERE seq>? ORDER BY seq LIMIT ?`),
  };
  const replaceStep = db.prepare(
    "UPDATE events SET body=json_set(body,'$.entry',json(?)) WHERE seq=?",
  );
  return {
    helpers: helperStore(db),
    smallJobs(from, to) {
      return db
        .prepare(`SELECT body FROM records WHERE bucket='smallJobs'
        AND json_extract(body,'$.at')>=? AND json_extract(body,'$.at')<? ORDER BY rowid`)
        .all(from, to)
        .map(decode);
    },
    usage: usageStore(db),
    releaseMemory() {
      db.exec("PRAGMA shrink_memory");
    },
    removePreview(entry) {
      if (!outgoing || entry.role !== "assistant" || !entry.visual)
        throw new Error("invalid_preview");
      // Only the visual changes. Re-indexing a stream would append the same text again.
      const updated = { ...entry, visual: undefined };
      save.run("entries", entry.entryId, JSON.stringify(updated), entry.taskId);
      this.publish({ type: "entry", entry: updated });
    },
    stepPage(source, after, limit, steps = true, previews = false) {
      return stepPages[source].all(Number(steps), Number(previews), after, limit).map((row) => ({
        position: Number(row.position),
        step: row.step ? JSON.parse(String(row.step)) : undefined,
      }));
    },
    replaceStepEvent(seq, step) {
      if (!outgoing) throw new Error("transaction_required");
      replaceStep.run(JSON.stringify(step), seq);
    },
    pages: pages(db),
    get(bucket, id) {
      const row = select.get(bucket, id);
      return row ? decode(row) : undefined;
    },
    all(bucket, owner) {
      return (owner === undefined ? list.all(bucket) : owned.all(bucket, owner)).map(decode);
    },
    put(bucket, id, record, owner) {
      if (!outgoing) throw new Error("transaction_required");
      save.run(bucket, id, JSON.stringify(record), owner ?? null);
      if (bucket === "tasks") {
        const task = record as Task;
        if (!task.sideOf) {
          index.run(bucket, id, id, task.title, task.updatedAt, null);
          if (task.goal) index.run("goals", id, id, task.goal.text, task.updatedAt, null);
        }
      } else if (bucket === "entries") {
        const entry = record as Entry;
        if (this.get("tasks", entry.taskId)?.sideOf) return;
        const value =
          entry.kind === "plan"
            ? entry.removed
              ? ""
              : entry.markdown
            : entry.kind === "message"
              ? entry.text
              : entry.kind === "tool"
                ? entry.title
                : entry.kind === "question"
                  ? entry.question.message
                  : entry.kind === "approval"
                    ? entry.approval.title
                    : undefined;
        const stream =
          entry.kind === "message" && entry.messageId
            ? JSON.stringify([entry.taskId, entry.turnId, entry.role, entry.messageId])
            : null;
        // Streamed chunks share one index row. Appending an empty string
        // would leave the original thought searchable after cleanup.
        if (entry.kind === "message" && entry.role === "thought" && !entry.text) {
          forgetThought.run(id, stream);
          return;
        }
        if (value !== undefined) index.run(bucket, id, entry.taskId, value, entry.at, stream);
      }
    },
    reply(taskId, entryId) {
      const e = this.get("entries", entryId);
      if (e?.taskId !== taskId || e.kind !== "message" || e.role !== "assistant")
        throw new Error("not_found");
      if (!e.messageId) return e.text;
      const row = db
        .prepare("SELECT content FROM search_text WHERE stream=?")
        .get(JSON.stringify([taskId, e.turnId, e.role, e.messageId]));
      return typeof row?.content === "string" ? row.content : e.text;
    },
    find: taskSearch(db),
    prompts(owner, before, limit) {
      const task = owner ?? null;
      return history
        .all(task, task, before ?? null, before ?? null, task, task, limit)
        .map((row) => String(row.id));
    },
    history(id, offset, full = false) {
      // Limit and slice before decoding. Do not read tools, thoughts, attachments or
      // cleared/undone content into an MCP response, even after switching agents.
      return db
        .prepare(`SELECT json_extract(e.body,'$.role') role, substr(json_extract(e.body,'$.text'),1,?) text
        FROM records e JOIN records t ON t.bucket='turns' AND t.id=json_extract(e.body,'$.turnId') AND t.owner=e.owner
        WHERE e.bucket='entries' AND e.owner=? AND json_extract(e.body,'$.kind')='message'
          AND json_extract(e.body,'$.role') IN ('assistant','user','steering')
          AND json_extract(t.body,'$.turn.undone')=0 AND coalesce(json_array_length(t.body,'$.turn.undonePaths'),0)=0
          AND e.rowid>coalesce((SELECT max(rowid) FROM records WHERE owner=? AND bucket='entries'
            AND json_extract(body,'$.divider')='context_cleared'),0)
        ORDER BY e.rowid DESC LIMIT ? OFFSET ?`)
        .all(full ? 2147483647 : 600, id, id, full ? 5 : 8, offset)
        .map((row) => ({ role: String(row.role), text: String(row.text) }));
    },
    search(text, limit, offset = 0, projectDir) {
      const rows = projectDir
        ? appLookup.all(text, projectDir, text, limit, offset)
        : lookup.all(text, text, limit);
      return rows.map((row) => ({
        taskId: String(row.task),
        entryId: row.entry ? String(row.entry) : undefined,
        title: String(row.title ?? ""),
        snippet: String(row.snippet),
        at: Number(row.stamp),
      }));
    },
    remove(bucket, id) {
      if (!outgoing) throw new Error("transaction_required");
      db.prepare("DELETE FROM records WHERE bucket=? AND id=?").run(bucket, id);
    },
    transaction,
    publish(data) {
      if (!outgoing) throw new Error("transaction_required");
      const event = { ...data, at: Date.now() };
      const seq = Number(append.run(JSON.stringify(event)).lastInsertRowid);
      outgoing.push(EngineEvent.parse({ ...event, seq }));
    },
    replay(after, limit) {
      return replay
        .all(after, limit)
        .map((row) => EngineEvent.parse({ ...decode(row), seq: row.seq }));
    },
    eventRange() {
      const row = db
        .prepare(
          "SELECT (SELECT MIN(seq) FROM events) AS first, (SELECT seq FROM sqlite_sequence WHERE name='events') AS last",
        )
        .get();
      const latestSeq = Number(row?.last ?? 0);
      return { firstSeq: Number(row?.first ?? latestSeq + 1), latestSeq };
    },
    deleteTask(id) {
      if (!outgoing) throw new Error("transaction_required");
      this.helpers.deleteTask(id);
      // Keep a small idempotency tombstone, without the prompt or attachments.
      for (const row of owned.all("commands", id)) {
        const { command, receipt } = decode(row);
        this.put("retired", command.commandId, { digest: digest(command), receipt });
      }
      db.prepare(
        "DELETE FROM records WHERE (bucket='tasks' AND id=?) OR (bucket IN ('drafts','appPages','entries','turns','commands','queues','contexts','sideArchives','branches','goals') AND owner=?)",
      ).run(id, id);
      // Trim a prefix so all remaining sequence numbers stay contiguous.
      db.prepare(`DELETE FROM events WHERE seq <= (SELECT MAX(seq) FROM events WHERE
        coalesce(json_extract(body,'$.taskId'),json_extract(body,'$.task.taskId'),json_extract(body,'$.entry.taskId'),
        json_extract(body,'$.turn.taskId'),json_extract(body,'$.receipt.taskId'))=?)`).run(id);
      this.publish({ type: "task_deleted", taskId: id });
    },
    close() {
      db.close();
    },
  };
}
