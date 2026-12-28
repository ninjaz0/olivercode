import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  AgentStatus,
  type Attachment,
  type Command,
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
  cursor?: Cursor;
  fallbackText?: string;
  attachments?: Attachment[];
  seedId?: string;
  seedFolder?: string;
  compact?: boolean;
  report?: Report;
  goalId?: string;
  acceptedAs?: string;
  snoozedEntryId?: string;
  rebuilt?: boolean;
  automatic?: boolean;
  quotaChecked?: boolean;
  quotaCancelled?: boolean;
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
interface Records {
  backupMisses: { count: number; at: number; maxBytes: number };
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
  entries: Entry;
  agents: Status;
  projects: Project;
  snapshotReleases: string[];
  resumes: [string, string][];
  commands: { command: Command; receipt: Receipt };
  retired: { digest: string; receipt: Receipt };
}
type WithoutEnvelope<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
type NewEvent = WithoutEnvelope<EngineEvent>;
type Step = Extract<Entry, { kind: "tool" }>;
export interface Store {
  usage: ReturnType<typeof usageStore>;
  stepPage(
    source: "entries" | "events",
    after: number,
    limit: number,
  ): { position: number; step?: Step }[];
  replaceStepEvent(seq: number, step: Step): void;
  get<K extends keyof Records>(bucket: K, id: string): Records[K] | undefined;
  all<K extends keyof Records>(bucket: K, owner?: string): Records[K][];
  put<K extends keyof Records>(bucket: K, id: string, record: Records[K], owner?: string): void;
  transaction<T>(action: () => T): T;
  publish(data: NewEvent): void;
  replay(after: number, limit: number): EngineEvent[];
  eventRange(): { firstSeq: number; latestSeq: number };
  remove(bucket: keyof Records, id: string): void;
  search(text: string, limit: number): SearchHit[];
  deleteTask(id: string): void;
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
];
export function firstSentence(text: string) {
  const trimmed = text.trim();
  return Array.from(trimmed.split(/[。！？!?\r\n]|\.(?=\s|$)/u, 1)[0] || trimmed)
    .slice(0, 80)
    .join("");
}
export function digest(command: Command) {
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
  const lookup = db.prepare(`SELECT task, CASE WHEN bucket='entries' THEN id END AS entry,
      stamp, substr(content,max(1,instr(lower(content),lower(?))-32),112) AS snippet,
      (SELECT content FROM search_text WHERE bucket='tasks' AND id=s.task) AS title
      FROM search_text AS s WHERE instr(lower(content),lower(?))>0
      ORDER BY stamp DESC,rowid DESC LIMIT ?`);
  const append = db.prepare("INSERT INTO events(body) VALUES(?)");
  const replay = db.prepare("SELECT seq,body FROM events WHERE seq>? ORDER BY seq LIMIT ?");
  // Limit *scanned* rows, including non-tools. A filter in WHERE would scan
  // an unbounded number of messages in one turn of the event loop.
  const pages = {
    entries: db.prepare(`SELECT rowid AS position,
      CASE WHEN json_extract(body, '$.kind')='tool' THEN body END AS step
      FROM records WHERE bucket='entries' AND rowid>? ORDER BY rowid LIMIT ?`),
    events: db.prepare(`SELECT seq AS position,
      CASE WHEN json_extract(body, '$.entry.kind')='tool' THEN json_extract(body, '$.entry') END AS step
      FROM events WHERE seq>? ORDER BY seq LIMIT ?`),
  };
  const replaceStep = db.prepare(
    "UPDATE events SET body=json_set(body,'$.entry',json(?)) WHERE seq=?",
  );
  return {
    usage: usageStore(db),
    stepPage(source, after, limit) {
      return pages[source].all(after, limit).map((row) => ({
        position: Number(row.position),
        step: row.step ? JSON.parse(String(row.step)) : undefined,
      }));
    },
    replaceStepEvent(seq, step) {
      if (!outgoing) throw new Error("transaction_required");
      replaceStep.run(JSON.stringify(step), seq);
    },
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
        if (value !== undefined) index.run(bucket, id, entry.taskId, value, entry.at, stream);
      }
    },
    search(text, limit) {
      return lookup.all(text, text, limit).map((row) => ({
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
      // Keep a small idempotency tombstone, without the prompt or attachments.
      for (const row of owned.all("commands", id)) {
        const { command, receipt } = decode(row);
        this.put("retired", command.commandId, { digest: digest(command), receipt });
      }
      db.prepare(
        "DELETE FROM records WHERE (bucket='tasks' AND id=?) OR (bucket IN ('entries','turns','commands','queues','contexts','sideArchives','branches','goals') AND owner=?)",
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
