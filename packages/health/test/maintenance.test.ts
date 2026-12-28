import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSettings, HealthState, type MaintenanceKind } from "@olivercode/contracts";
import { rebuildSearch, sqlite } from "../../engine/src/store.ts";
import { createHealth } from "../src/index.ts";
import { listBackups, removeBackups } from "../src/maintenance.ts";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-maintenance-"));
  const file = join(root, "engine.sqlite");
  const store = sqlite(file, () => {});
  const db = new DatabaseSync(file);
  const settings = AppSettings.parse({ health: { preset: "off" }, usage: { keepDays: 30 } });
  db.exec(`INSERT INTO records VALUES('tasks','t',NULL,'{"title":"图纸","turnId":"r"}'),('turns','r','t','{"plan":{"text":"private"}}'),
    ('entries','a','t','{"kind":"message","role":"user","text":"尺寸","at":1}');
    INSERT INTO usage_turns VALUES(1,'a','t',1,'test','m',1,NULL,NULL);
    INSERT INTO usage_parts VALUES(1,'m','','',12,10,0,2,NULL);
    INSERT INTO usage_hours VALUES(0,'test','m','','','',1,12,10,0,2,NULL);`);
  let changes = 0;
  const service = createHealth({
    file,
    settings: () => settings,
    tasks: [],
    executable: process.execPath,
    worker: fileURLToPath(new URL("../src/child.ts", import.meta.url)),
    searchSql: rebuildSearch,
    owned: () => [],
    stop: async () => {
      assert.fail("not owned");
    },
    pruned: () => {
      changes++;
    },
  });
  const api = service.handlers;
  t.after(async () => {
    await service.close();
    store.close();
    db.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const records = () => db.prepare("SELECT * FROM records ORDER BY bucket").all();
  const wait = async () => {
    const done = Promise.withResolvers<void>();
    const off = service.subscribe(({ state }) => {
      if (state.job?.state !== "running") done.resolve();
    });
    try {
      if ((await api.status({})).job?.state === "running") await done.promise;
      return HealthState.parse(await api.status({})).job;
    } finally {
      off();
    }
  };
  async function execute(kind: MaintenanceKind) {
    const plan = await api.preview({ kind });
    assert.deepEqual(
      Object.keys(plan).filter((k) => ["revision", "file", "before", "searchSql"].includes(k)),
      [],
    );
    await api.run({ planId: plan.planId });
    const job = await wait();
    assert.equal(job?.state, "completed", JSON.stringify(job));
    return job;
  }
  return { file, db, records, settings, api, service, wait, execute, changes: () => changes };
}
test("修复先保存一致的 WAL 备份，重建搜索并且只允许删除所选的专用备份", async (t) => {
  const f = await fixture(t);
  const records = f.records();
  assert.equal((await f.api.preview({ kind: "repair" })).problems.includes("search"), true);
  const first = await f.execute("repair");
  assert.equal(f.db.prepare("SELECT content FROM search_text WHERE id='a'").get()?.content, "尺寸");
  assert.deepEqual(f.records(), records);
  const entry = (await f.api.backups({}))[0];
  assert.ok(entry);
  assert.equal(first?.backupId, entry.id);
  const dir = join(f.file, "..", "repair-backups");
  const path = join(dir, `${entry.id}.sqlite`);
  const backup = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(backup.prepare("SELECT * FROM records ORDER BY bucket").all(), records);
    assert.equal(backup.prepare("SELECT count(*) AS n FROM search_text").get()?.n, 0);
  } finally {
    backup.close();
  }
  const second = await f.execute("repair");
  assert.notEqual(first?.backupId, second?.backupId);
  await writeFile(join(dir, "keep.txt"), "unchanged");
  const other = randomUUID();
  await link(join(dir, "keep.txt"), join(dir, `${other}.sqlite`));
  await assert.rejects(removeBackups(f.file, [entry.id, other]), /unknown_backup/);
  await assert.rejects(removeBackups(f.file, ["../engine"]), /unknown_backup/);
  assert.equal((await listBackups(f.file)).length, 2);
  await f.api.removeBackups({ ids: [entry.id] });
  assert.deepEqual(
    (await listBackups(f.file)).map((b) => b.id),
    [second?.backupId],
  );
  assert.equal(await readFile(join(dir, "keep.txt"), "utf8"), "unchanged");
});
test("在单独进程整理、归还和中断，任务与对话原样保留，编号只能用一次", async (t) => {
  const f = await fixture(t);
  const records = f.records();
  const plan = await f.api.preview({ kind: "reclaim" });
  const job = await f.api.run({ planId: plan.planId });
  await assert.rejects(f.api.cancel({ jobId: randomUUID() }), /job_finished/);
  await f.api.cancel({ jobId: job.jobId });
  assert.equal((await f.wait())?.state, "cancelled");
  await assert.rejects(f.api.run({ planId: plan.planId }), /stale_plan/);
  assert.equal((await f.execute("clean")).removed, 1);
  assert.equal(f.changes(), 1);
  assert.equal((await f.execute("clean")).removed, 0);
  await f.execute("reclaim");
  for (const table of ["usage_turns", "usage_hours", "usage_parts"])
    assert.equal(f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n, 0);
  assert.deepEqual(f.records(), records);
  assert.equal(f.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
});
test("数据或保留期有变就拒绝旧预览，不能伪造进程号或停止已结束的任务", async (t) => {
  const f = await fixture(t);
  const plan = await f.api.preview({ kind: "repair" });
  f.db.exec("INSERT INTO events(body) VALUES('{}')");
  await f.api.run({ planId: plan.planId });
  assert.equal((await f.wait())?.code, "stale_plan");
  assert.deepEqual(await f.api.backups({}), []);
  const next = await f.api.preview({ kind: "clean" });
  f.settings.usage.keepDays = 0;
  await assert.rejects(f.api.run({ planId: next.planId }), /stale_plan/);
  await assert.rejects(f.api.stop({ taskId: "t", turnId: "r" }), /task_changed/);
});

test("重建搜索覆盖现行目标与方案，不把已删方案或旁边问的内容放进主搜索", async (t) => {
  const f = await fixture(t);
  f.db.exec(`
    UPDATE records SET body=json_set(body,'$.goal.text','做图纸') WHERE bucket='tasks' AND id='t';
    INSERT INTO records VALUES
      ('tasks','side',NULL,'{"title":"旁边问","sideOf":"t"}'),
      ('entries','side-a','side','{"kind":"message","text":"旁边的回答"}'),
      ('entries','plan','t','{"kind":"plan","markdown":"第一步"}'),
      ('entries','gone','t','{"kind":"plan","markdown":"旧方案","removed":true}'),
      ('entries','m1','t','{"kind":"message","text":"一","messageId":"m","turnId":"r","role":"assistant"}'),
      ('entries','m2','t','{"kind":"message","text":"起","messageId":"m","turnId":"r","role":"assistant"}');
  `);
  const before = f.records();
  await f.execute("repair");
  assert.deepEqual(f.records(), before);
  const content = f.db
    .prepare("SELECT content FROM search_text")
    .all()
    .map((r) => r.content);
  assert.deepEqual(content.sort(), ["做图纸", "第一步", "一起", "图纸", "尺寸"].sort());
  assert.deepEqual((await f.api.preview({ kind: "repair" })).problems, []);
});
test("无法建立专用备份目录时保持原库不变", async (t) => {
  const f = await fixture(t);
  const records = f.records();
  await writeFile(join(f.file, "..", "repair-backups"), "existing file");
  const plan = await f.api.preview({ kind: "repair" });
  await f.api.run({ planId: plan.planId });
  assert.equal((await f.wait())?.state, "failed");
  assert.deepEqual(f.records(), records);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM search_text").get()?.n, 0);
});
