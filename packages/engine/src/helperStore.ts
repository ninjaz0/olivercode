import type { DatabaseSync } from "node:sqlite";
import type { Notice } from "./delegates.ts";
import type { SavedGrant } from "./grants.ts";

// Only a running engine can deliver mail. Preserve grants from the earlier
// records format, but never replay old notifications after opening a database.
export const helperSchema = `
  CREATE TABLE IF NOT EXISTS helper_mail (
    id TEXT PRIMARY KEY, parent TEXT NOT NULL, child TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  );
  CREATE INDEX IF NOT EXISTS helper_parent ON helper_mail(parent);
  CREATE TABLE IF NOT EXISTS tool_grants (id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)));
  INSERT OR IGNORE INTO tool_grants SELECT id,body FROM records WHERE bucket='toolGrants';
  DELETE FROM records WHERE bucket IN ('toolGrants','helperMail');
  CREATE TABLE IF NOT EXISTS helper_wakes (task TEXT PRIMARY KEY, count INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS helper_dispatches (turn TEXT PRIMARY KEY, root TEXT NOT NULL, count INTEGER NOT NULL);
`;

export function helperStore(db: DatabaseSync) {
  function write(sql: string, ...args: string[]) {
    if (!db.isTransaction) throw new Error("transaction_required");
    return db.prepare(sql).run(...args);
  }
  function disarm(id: string) {
    write("DELETE FROM helper_mail WHERE parent=? OR child=?", id, id);
  }
  function reset(id: string) {
    write("DELETE FROM helper_wakes WHERE task=?", id);
  }
  return {
    grants(): SavedGrant[] {
      return db
        .prepare("SELECT body FROM tool_grants ORDER BY rowid")
        .all()
        .map((row) => JSON.parse(String(row.body)));
    },
    saveGrant(saved: SavedGrant) {
      write("INSERT INTO tool_grants VALUES(?,?)", saved.grant.grantId, JSON.stringify(saved));
    },
    removeGrant(id: string) {
      write("DELETE FROM tool_grants WHERE id=?", id);
    },
    clearMail() {
      write("DELETE FROM helper_mail");
    },
    parents() {
      return db
        .prepare("SELECT DISTINCT parent FROM helper_mail")
        .all()
        .map((r) => String(r.parent));
    },
    mail(id: string): Notice[] {
      return db
        .prepare("SELECT body FROM helper_mail WHERE parent=? ORDER BY rowid")
        .all(id)
        .map((r) => JSON.parse(String(r.body)));
    },
    post(parent: string, notice: Notice) {
      write(
        "INSERT OR IGNORE INTO helper_mail VALUES(?,?,?,?)",
        notice.key,
        parent,
        notice.child,
        JSON.stringify(notice),
      );
    },
    discard(key: string) {
      write("DELETE FROM helper_mail WHERE id=?", key);
    },
    disarm,
    reset,
    wakes(task: string) {
      return Number(
        db.prepare("SELECT count FROM helper_wakes WHERE task=?").get(task)?.count ?? 0,
      );
    },
    wake(task: string) {
      write(
        "INSERT INTO helper_wakes VALUES(?,1) ON CONFLICT(task) DO UPDATE SET count=count+1",
        task,
      );
    },
    sent(turn: string) {
      return Number(
        db.prepare("SELECT count FROM helper_dispatches WHERE turn=?").get(turn)?.count ?? 0,
      );
    },
    dispatch(root: string, turn: string) {
      write(
        "INSERT INTO helper_dispatches VALUES(?,?,1) ON CONFLICT(turn) DO UPDATE SET count=count+1",
        turn,
        root,
      );
    },
    deleteTask(id: string) {
      disarm(id);
      reset(id);
      write("DELETE FROM helper_dispatches WHERE root=?", id);
    },
  };
}
