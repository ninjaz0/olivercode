import { DatabaseSync } from "node:sqlite";
import {
  type AgentStatus,
  type Command,
  type Cursor,
  EngineEvent,
  type Entry,
  type Quota,
  type Receipt,
  type Task,
  type Turn,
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
}
export interface TurnRecord {
  turn: Turn;
  plan: Plan;
  undo?: Journal;
}
interface Records {
  tasks: Task;
  turns: TurnRecord;
  entries: Entry;
  agents: Status;
  projects: Project;
  commands: { command: Command; receipt: Receipt };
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
  close(): void;
}

const migrations = [
  `CREATE TABLE records (
    bucket TEXT NOT NULL, id TEXT NOT NULL, owner TEXT, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY(bucket,id)
 );
 CREATE INDEX records_owner ON records(bucket,owner);`,
  `CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL CHECK(json_valid(body)));`,
];
function decode(row: Record<string, unknown>) {
  if (typeof row.body !== "string") throw new Error("invalid_data");
  return JSON.parse(row.body);
}

// All mutations are synchronous, including appending events to the replay log.
// Notify observers only after COMMIT. Never await or start processes inside a transaction.
export function sqlite(path: string, notify: (event: EngineEvent) => void): Store {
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
    close() {
      db.close();
    },
  };
}
