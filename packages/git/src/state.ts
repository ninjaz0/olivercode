import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GitPermission, GitReceipt } from "@olivercode/contracts";
import { fail } from "./process.ts";

export class LocalState {
  readonly db: DatabaseSync;
  constructor(dir?: string) {
    this.db = new DatabaseSync(dir ? join(dir, "git.sqlite") : ":memory:", { timeout: 2500 });
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL)",
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS actions(
        id TEXT PRIMARY KEY, repo TEXT NOT NULL, kind TEXT NOT NULL, destination TEXT,
        branch TEXT NOT NULL, version TEXT NOT NULL, previous TEXT, head TEXT,
        count INTEGER NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS by_repo ON actions(repo,kind,at DESC);
      CREATE INDEX IF NOT EXISTS by_phase ON actions(outcome,at)`);
    this.db
      .prepare("DELETE FROM actions WHERE outcome='planned' AND at<?")
      .run(Date.now() - 15 * 60000);
  }
  plan(
    repo: string,
    kind: "commit" | "push",
    plan: { planId: string; version: string; branch?: string; head?: string; previous?: string },
    count: number,
    destination?: string,
  ) {
    this.db
      .prepare("DELETE FROM actions WHERE outcome='planned' AND at<?")
      .run(Date.now() - 15 * 60000);
    this.db
      .prepare("INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,'planned',?)")
      .run(
        plan.planId,
        repo,
        kind,
        destination ?? null,
        plan.branch ?? "",
        plan.version,
        kind === "commit" ? (plan.head ?? null) : (plan.previous ?? null),
        kind === "commit" ? null : (plan.head ?? null),
        count,
        Date.now(),
      );
  }
  begin(repo: string, plan: { planId: string; version: string }, head: string, count: number) {
    // Persist uncertainty before crossing the point of no return. A restart
    // can only read or verify the result, never replay this request.
    const changed = this.db
      .prepare(
        "UPDATE actions SET outcome=CASE WHEN kind='commit' THEN 'check' ELSE 'unknown' END, at=?, head=?,count=? WHERE repo=? AND id=? AND version=? AND outcome='planned'",
      )
      .run(Date.now(), head, count, repo, plan.planId, plan.version);
    if (!changed.changes) fail("stale_plan");
  }
  failed(id: string) {
    // Once begun, an exception cannot prove that the write did not happen.
    this.db
      .prepare("UPDATE actions SET outcome='failed', at=? WHERE id=? AND outcome='planned'")
      .run(Date.now(), id);
  }
  finish(id: string, outcome: GitReceipt["outcome"]) {
    this.db
      .prepare("UPDATE actions SET outcome=?, at=? WHERE id=? AND outcome IN ('check','unknown')")
      .run(outcome, Date.now(), id);
  }
  last(repo: string, kind: "commit" | "push", destination?: string) {
    const row = this.db
      .prepare(
        "SELECT id,branch,previous,head,count,outcome,at FROM actions WHERE repo=? AND kind=? AND outcome NOT IN ('planned','failed') AND (? IS NULL OR destination=?) ORDER BY at DESC,rowid DESC LIMIT 1",
      )
      .get(repo, kind, destination ?? null, destination ?? null);
    if (row) return GitReceipt.parse({ ...row, previous: row.previous ?? undefined });
  }
  approved(id: string) {
    return !!this.db.prepare("SELECT 1 FROM grants WHERE id=?").get(id);
  }
  remember({ id, kind, name }: GitPermission) {
    this.db.prepare("INSERT OR REPLACE INTO grants VALUES (?,?,?)").run(id, kind, name);
  }
  permissions() {
    return this.db
      .prepare("SELECT * FROM grants ORDER BY name")
      .all()
      .map((row) => GitPermission.parse(row));
  }
  revoke(id: string) {
    this.db.prepare("DELETE FROM grants WHERE id=?").run(id);
  }
  close() {
    this.db.close();
  }
}
