import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { type EngineEvent, Project, TaskState } from "@olivercode/contracts";
import { overlaps, pathKey } from "../src/paths.ts";
import { transition } from "../src/state.ts";
import { sqlite } from "../src/store.ts";

test("Windows real path keys, roots, drive letters, slash variants, UNC and sibling boundaries", () => {
  assert.equal(pathKey("C:/Users/X/../a/", "win32"), "c:\\users\\a");
  assert.ok(overlaps("C:/Users/X", "c:\\users\\x\\项目", "win32"));
  assert.ok(overlaps("\\\\?\\C:\\demo", "C:/DEMO", "win32"));
  assert.ok(overlaps("\\\\?\\UNC\\SERVER\\share\\abc", "\\\\server\\share\\abc\\child", "win32"));
  assert.ok(!overlaps("D:/x", "C:/x", "win32"));
  assert.ok(!overlaps("C:/test", "c:/test2", "win32"));
  assert.ok(overlaps("/a/b", "/a", "darwin"));
  assert.ok(!overlaps("/A", "/a", "darwin"));
});
test("randomized out-of-order commands and agent events never resurrect a finished turn", () => {
  let state: TaskState = "queued";
  let seed = 4242;
  const events = {
    schedule: "running",
    question: "awaiting_answer",
    permission: "awaiting_approval",
    done: "completed",
    stop: "stopped",
    failure: "failed",
    limit: "quota_exhausted",
    exit: "interrupted",
    auth: "login_required",
    next: "queued",
  } as const;
  const seen = new Set<TaskState>();
  for (let n = 0; n < 10000; n++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const next = Object.values(events)[seed % 10] ?? "queued";
    const legal =
      state === "queued"
        ? ["running", "interrupted", "stopped"].includes(next)
        : ["running", "awaiting_answer", "awaiting_approval"].includes(state)
          ? next !== "queued" && state !== next
          : next === "queued";
    if (legal) state = transition(state, next);
    else assert.throws(() => transition(state, next), /invalid_transition/);
    seen.add(state);
  }
  assert.equal(seen.size, TaskState.options.length);
});
test("migration, transaction rollback and committed event order", (t) => {
  const root = mkdtempSync(join(tmpdir(), "db-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const path = join(root, "engine.sqlite");
  const emitted: EngineEvent[] = [];
  const db = sqlite(path, (event) => emitted.push(event));
  const project = Project.parse({ projectDir: root, trusted: true, recoveryPending: false });
  assert.throws(() =>
    db.transaction(() => {
      db.put("projects", root, project);
      db.publish({ type: "project", ...project });
      throw new Error("abort");
    }),
  );
  assert.equal(db.get("projects", root), undefined);
  assert.equal(emitted.length, 0);
  assert.deepEqual(db.replay(0, 100), []);
  db.transaction(() => {
    db.put("projects", root, project);
    db.publish({ type: "project", ...project });
    assert.equal(emitted.length, 0);
  });
  assert.deepEqual(db.replay(0, 100), emitted);
  db.close();
  const old = new DatabaseSync(path);
  old.exec("DROP TABLE events; PRAGMA user_version=1");
  old.close();
  const upgraded = sqlite(path, () => {});
  assert.deepEqual(upgraded.get("projects", root), project);
  assert.deepEqual(upgraded.replay(0, 100), []);
  upgraded.close();
});

test("v2 migration derives old titles, keeps undo backups and assigns command ownership", (t) => {
  const root = mkdtempSync(join(tmpdir(), "upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const path = join(root, "engine.sqlite");
  sqlite(path, () => {}).close();
  const old = new DatabaseSync(path);
  const save = old.prepare("INSERT INTO records(bucket,id,owner,body) VALUES(?,?,?,?)");
  const identity = { taskId: "t", turnId: "turn", state: "completed" };
  save.run(
    "tasks",
    "t",
    null,
    JSON.stringify({
      ...identity,
      agentId: "test",
      projectDir: root,
      workDir: root,
      quota: { kind: "unknown" },
      createdAt: 1,
      updatedAt: 2,
    }),
  );
  save.run(
    "entries",
    "first",
    "t",
    JSON.stringify({
      ...identity,
      entryId: "first",
      at: 1,
      kind: "message",
      role: "user",
      text: "整理图片。然后生成摘要",
    }),
  );
  save.run(
    "turns",
    "turn",
    "t",
    JSON.stringify({
      turn: { ...identity, startedAt: 1, undone: true, skipped: [] },
      plan: { text: "test", commandId: "first" },
      undo: { id: "j", backup: "saved", paths: ["demo"] },
    }),
  );
  save.run(
    "commands",
    "first",
    null,
    JSON.stringify({
      command: { type: "stop", taskId: "t", commandId: "first" },
      receipt: { taskId: "t", commandId: "first", type: "receipt", status: "done" },
    }),
  );
  old.exec("PRAGMA user_version=2");
  old.close();
  const db = sqlite(path, () => {});
  try {
    assert.equal(db.get("tasks", "t")?.title, "整理图片");
    assert.equal(db.get("turns", "turn")?.turn.canRedo, true);
    assert.equal(db.get("turns", "turn")?.undoStack?.[0]?.backup, "saved");
    db.transaction(() => db.deleteTask("t"));
    assert.equal(db.get("commands", "first"), undefined);
    assert.equal(db.get("retired", "first")?.receipt.status, "done");
  } finally {
    db.close();
  }
});
