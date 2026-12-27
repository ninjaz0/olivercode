import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentStatus,
  type Attachment,
  type Command,
  type Cursor,
  EngineEvent,
  type Entry,
  type Quota,
  type Receipt,
  Task,
  Turn,
} from "@olivercode/contracts";
import type { Journal } from "@olivercode/snapshots";
export interface Project {
  projectDir: string;
  trusted: boolean;
  recoveryPending: boolean;
}
export interface Status {
  status: AgentStatus;
  quota: Quota;
}
export interface Plan {
  commandId: string;
  text: string;
  sessionId?: string;
  cursor?: Cursor;
  attachments?: Attachment[];
  rebuilt?: boolean;
}
export interface TurnRecord {
  turn: Turn;
  plan: Plan;
  undoStack?: Journal[];
  lastApplied?: { id: string; previous?: Journal };
}
interface Records {
  tasks: Task;
  turns: TurnRecord;
  entries: Entry;
  agents: Status;
  projects: Project;
  snapshotReleases: string[];
  commands: { command: Command; receipt: Receipt };
  retired: { digest: string; receipt: Receipt };
}
type WithoutEnvelope<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
type NewEvent = WithoutEnvelope<EngineEvent>;
export interface Store {
  get<K extends keyof Records>(bucket: K, id: string): Records[K] | undefined;
  all<K extends keyof Records>(bucket: K, owner?: string): Records[K][];
  put<K extends keyof Records>(bucket: K, id: string, record: Records[K], owner?: string): void;
  transaction<T>(action: () => T): T;
  publish(data: NewEvent): void;
  replay(after: number, limit: number): EngineEvent[];
  eventRange(): { firstSeq: number; latestSeq: number };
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
      if (version < 3) {
        const update = db.prepare("UPDATE records SET body=? WHERE bucket=? AND id=?");
        const firstUser = db.prepare(`SELECT json_extract(body,'$.text') AS text FROM records
          WHERE bucket='entries' AND owner=? AND json_extract(body,'$.role')='user' ORDER BY rowid LIMIT 1`);
        for (const row of db
          .prepare("SELECT bucket,id,body FROM records WHERE bucket IN ('tasks','turns')")
          .all()) {
          const old = decode(row);
          if (row.bucket === "tasks" && !old.title) {
            const text = firstUser.get(String(row.id))?.text;
            if (typeof text === "string") old.title = firstSentence(text);
          }
          const next =
            row.bucket === "tasks" ? Task.parse(old) : { ...old, turn: Turn.parse(old.turn) };
          update.run(JSON.stringify(next), String(row.bucket), String(row.id));
        }
      }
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
  const append = db.prepare("INSERT INTO events(body) VALUES(?)");
  const replay = db.prepare("SELECT seq,body FROM events WHERE seq>? ORDER BY seq LIMIT ?");
  return {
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
        "DELETE FROM records WHERE (bucket='tasks' AND id=?) OR (bucket IN ('entries','turns','commands') AND owner=?)",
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
