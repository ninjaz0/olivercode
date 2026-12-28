import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  type Flow,
  type FlowRun,
  FlowSummary,
  type FlowValues,
  limitPermission,
  ServiceError,
  scheduleTime,
} from "@olivercode/contracts";
import { cursor, historyLimit } from "../timing.ts";

export function fail(code = "flow_changed"): never {
  throw new ServiceError(code);
}
export const week = 7 * 86400000;
export interface Calendar {
  day?: number;
  lastDueAt?: number;
}
export class FlowStore {
  readonly db: DatabaseSync;
  readonly now: () => number;
  readonly changed: () => void;
  constructor(file: string, now: () => number, changed: () => void) {
    this.now = now;
    this.changed = changed;
    this.db = new DatabaseSync(file);
    this.db.exec(`
   PRAGMA journal_mode=WAL;
   PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS definitions(id TEXT,revision INTEGER,body TEXT,PRIMARY KEY(id,revision));
   CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,calendar TEXT);
   CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,flow TEXT,active INTEGER,skipped INTEGER,summary TEXT,body TEXT);
   CREATE INDEX IF NOT EXISTS live ON runs(active,flow);
   CREATE INDEX IF NOT EXISTS history ON runs(flow,skipped);
   CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,flow TEXT,run TEXT);
   CREATE TABLE IF NOT EXISTS memory(flow TEXT,name TEXT,value TEXT,PRIMARY KEY(flow,name));
   CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY, flow TEXT,run TEXT,channel TEXT,value TEXT,expires INTEGER);
   CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,body TEXT);
   CREATE TABLE IF NOT EXISTS commands(flow TEXT,command TEXT,folder TEXT,PRIMARY KEY(flow,command));
   CREATE TABLE IF NOT EXISTS seen(flow TEXT,event TEXT,PRIMARY KEY(flow,event));
  `);
  }
  tx<T>(work: () => T) {
    const before = this.db.prepare("SELECT total_changes() AS n").get()?.n;
    this.db.exec("BEGIN IMMEDIATE");
    let value: T;
    try {
      value = work();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    if (before !== this.db.prepare("SELECT total_changes() AS n").get()?.n) this.changed();
    return value;
  }
  get preferences(): { enabled: boolean; skipped: number } {
    const row = this.db.prepare("SELECT body FROM settings WHERE id='preferences'").get();
    return row ? JSON.parse(String(row.body)) : { enabled: true, skipped: 100 };
  }
  all(): Flow[] {
    return this.db
      .prepare("SELECT body FROM catalog ORDER BY rowid DESC")
      .all()
      .map((row) => JSON.parse(String(row.body)));
  }
  flow(id: string, revision?: number): Flow {
    const row = this.db.prepare("SELECT body,revision FROM catalog WHERE id=?").get(id);
    if (!row || (revision !== undefined && row.revision !== revision)) fail();
    return JSON.parse(String(row.body));
  }
  version(id: string, revision: number): Flow {
    const row = this.db
      .prepare("SELECT body FROM definitions WHERE id=? AND revision=?")
      .get(id, revision);
    if (!row) fail();
    return JSON.parse(String(row.body));
  }
  calendar(id: string): Calendar {
    return JSON.parse(
      String(this.db.prepare("SELECT calendar FROM catalog WHERE id=?").get(id)?.calendar ?? "{}"),
    );
  }
  update(flow: Flow, calendar = this.calendar(flow.flowId)) {
    this.db
      .prepare("INSERT OR REPLACE INTO catalog VALUES(?,?,?,?)")
      .run(flow.flowId, flow.revision, JSON.stringify(flow), JSON.stringify(calendar));
  }
  versions(flow: Flow) {
    const result: Record<string, number> = {};
    const stack = new Set<string>();
    const visit = (f: Flow) => {
      if (stack.has(f.flowId) || stack.size >= 16) fail("flow_cycle");
      if (result[f.flowId]) return;
      if (f.projectDir !== flow.projectDir) fail("flow_folder");
      result[f.flowId] = f.revision;
      stack.add(f.flowId);
      for (const step of f.definition.steps)
        for (const item of step.kind === "parallel" ? step.actions : [step])
          if (item.kind === "call") visit(this.flow(item.flowId));
      stack.delete(f.flowId);
    };
    visit(flow);
    return result;
  }
  save(flow: Flow) {
    this.versions(flow);
    const { trigger } = flow.definition;
    const cadence = trigger.kind === "schedule" ? trigger.cadence : undefined;
    if (cadence && flow.enabled) {
      flow.nextAt = scheduleTime(cadence, this.now());
      if (!flow.nextAt) fail("flow_past");
    }
    if (!flow.enabled) this.forget(flow.flowId);
    const previous = this.all().find((f) => f.flowId === flow.flowId);
    if (
      previous &&
      (previous.enabled !== flow.enabled ||
        JSON.stringify(previous.definition.trigger) !== JSON.stringify(trigger))
    )
      this.db.prepare("DELETE FROM seen WHERE flow=?").run(flow.flowId);
    this.update(flow, cadence ? cursor(cadence, flow.nextAt) : {});
    this.db
      .prepare("INSERT INTO definitions VALUES (?,?,?)")
      .run(flow.flowId, flow.revision, JSON.stringify(flow));
    return flow;
  }
  read(id: string): FlowRun {
    const row = this.db.prepare("SELECT body FROM runs WHERE id=?").get(id);
    if (!row) fail("flow_run_missing");
    return JSON.parse(String(row.body));
  }
  live(): FlowRun[] {
    return this.db
      .prepare("SELECT body FROM runs WHERE active=1 ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.body)));
  }
  history(id: string, limit = historyLimit + 1000): FlowSummary[] {
    return this.db
      .prepare("SELECT summary FROM runs WHERE flow=? ORDER BY rowid DESC LIMIT ?")
      .all(id, limit)
      .map((row) => JSON.parse(String(row.summary)));
  }
  recent(id: string): FlowSummary[] {
    return this.db
      .prepare(
        "SELECT summary FROM runs WHERE flow=? AND skipped=0 ORDER BY active DESC, json_extract(summary,'$.state')='queued', rowid DESC LIMIT 1",
      )
      .all(id)
      .map((row) => JSON.parse(String(row.summary)));
  }
  put(run: FlowRun) {
    const summary = FlowSummary.parse({
      ...run,
      progress: Object.fromEntries(run.receipts.map((r) => [r.stepId, r.state])),
    });
    const body = JSON.stringify(run);
    if (this.db.prepare("SELECT body FROM runs WHERE id=?").get(run.runId)?.body === body)
      return summary;
    const skipped = run.state === "skipped" ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO runs VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=excluded.active,skipped=excluded.skipped,summary=excluded.summary,body=excluded.body`,
      )
      .run(
        run.runId,
        run.flowId,
        run.endedAt === undefined ? 1 : 0,
        skipped,
        JSON.stringify(summary),
        body,
      );
    if (run.endedAt !== undefined) {
      this.db
        .prepare(`DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs WHERE active=0 AND flow=? AND skipped=? AND id NOT IN
   (SELECT json_extract(j.value,'$.childId') FROM runs r,json_each(r.body,'$.receipts') j WHERE r.active=1 AND json_extract(j.value,'$.childId') IS NOT NULL)
   ORDER BY rowid DESC LIMIT -1 OFFSET ?)`)
        .run(run.flowId, skipped, skipped ? this.preferences.skipped : historyLimit);
    }
    return summary;
  }
  // One exact command of one workflow in one folder. Any edit to it asks again.
  allow(flowId: string, command: string, folder: string) {
    this.db.prepare("INSERT OR REPLACE INTO commands VALUES(?,?,?)").run(flowId, command, folder);
  }
  allowed(flowId: string, command: string) {
    const row = this.db
      .prepare("SELECT folder FROM commands WHERE flow=? AND command=?")
      .get(flowId, command);
    return row ? String(row.folder) : undefined;
  }
  forget(flowId: string) {
    this.db.prepare("DELETE FROM commands WHERE flow=?").run(flowId);
  }
  start(
    flow: Flow,
    source: FlowRun["source"],
    requestId: string,
    input: FlowValues = {},
    options: {
      subject?: string;
      parent?: FlowRun;
      retry?: { run: FlowRun; stepId: string };
      skip?: string;
    } = {},
  ) {
    flow = structuredClone(flow);
    const { flowId, revision, definition } = flow;
    // Someone else wrote this input. The user's choice stands up to editing files, which a
    // backup can undo, but outside text must never run commands without a question.
    if (["issue", "pull", "hook"].includes(source) && definition.permission === "all")
      definition.permission = "edit";
    const prev = this.db.prepare("SELECT flow,run FROM requests WHERE id=?").get(requestId);
    if (prev) {
      if (prev.flow !== flowId) fail();
      return FlowSummary.parse(this.read(String(prev.run)));
    }
    const { parent, retry, skip, subject } = options;
    if (!this.preferences.enabled && !parent) fail("flows_disabled");
    if (!flow.enabled && !retry) fail("flow_disabled");
    if (parent)
      definition.permission = limitPermission(
        definition.permission,
        parent.flow.definition.permission,
      );
    const now = this.now();
    const run: FlowRun = {
      flowId,
      revision,
      flow,
      source,
      subject,
      input,
      runId: randomUUID(),
      startedAt: now,
      parentId: parent?.runId,
      title: definition.title,
      tags: definition.tags,
      state: skip ? "skipped" : "queued",
      endedAt: skip ? now : undefined,
      reason: skip,
      current: skip ? undefined : definition.steps[0]?.id,
      receipts: [],
      versions: parent?.versions ?? this.versions(flow),
    };
    if (retry) {
      const old = retry.run;
      definition.permission = limitPermission(
        definition.permission,
        old.flow.definition.permission,
      );
      const index = old.receipts.findIndex((r) => r.stepId === retry.stepId);
      if (
        old.endedAt === undefined ||
        old.state === "skipped" ||
        index < 0 ||
        ![...definition.steps, definition.cleanup].some((s) => s?.id === retry.stepId)
      )
        fail();
      const prefix = (d: Flow["definition"]) =>
        d.cleanup?.id === retry.stepId
          ? d.steps
          : d.steps.slice(
              0,
              d.steps.findIndex((s) => s.id === retry.stepId),
            );
      if (JSON.stringify(prefix(definition)) !== JSON.stringify(prefix(old.flow.definition)))
        fail("flow_prefix_changed");
      if (definition.cleanup?.id === retry.stepId) run.ending = old.ending ?? "done";
      run.retryOf = old.runId;
      run.current = retry.stepId;
      run.receipts = old.receipts.slice(0, index);
    }
    this.db.prepare("INSERT INTO requests VALUES(?,?,?)").run(requestId, flowId, run.runId);
    return this.put(run);
  }
}
