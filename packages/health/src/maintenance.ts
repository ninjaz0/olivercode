import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rename, rm, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type {
  HealthBackup,
  MaintenanceKind,
  MaintenancePlan,
  MaintenanceStatus,
} from "@olivercode/contracts";
import { pruneHours } from "@olivercode/usage";

export type Plan = MaintenancePlan & { revision: string; before: number };
export type Operation = {
  file: string;
  kind: MaintenanceKind;
  before: number;
  expected?: Plan;
  searchSql: string;
  jobId: string;
};
export type Outcome = Pick<MaintenanceStatus, "backupId" | "removed" | "reclaimed">;
const name = /^([a-f0-9-]{36})\.sqlite$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
async function folder(file: string, create = false) {
  const base = await realpath(dirname(file));
  const dir = join(base, "repair-backups");
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await lstat(dir)).isSymbolicLink() || (await realpath(dir)) !== dir)
    throw new Error("unsafe_backup");
  return dir;
}
async function regular(path: string) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error("unsafe_file");
  return entry;
}
export async function listBackups(file: string) {
  const backups: HealthBackup[] = [];
  let dir: string;
  try {
    dir = await folder(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  for (const item of await readdir(dir)) {
    const id = name.exec(item)?.[1];
    if (!id || !uuid.test(id)) continue;
    const entry = await regular(join(dir, item)).catch(() => undefined);
    if (entry) backups.push({ id, at: Math.floor(entry.mtimeMs), bytes: entry.size });
  }
  return backups.sort((a, b) => b.at - a.at);
}
export async function removeBackups(file: string, ids: string[]) {
  const items = await listBackups(file);
  const chosen = new Set(ids);
  if (items.filter((item) => chosen.has(item.id)).length !== chosen.size)
    throw new Error("unknown_backup");
  for (const id of chosen) {
    const path = join(await folder(file), `${id}.sqlite`);
    await regular(path);
    await rm(path);
  }
}
export async function discardPartial(file: string, jobId: string) {
  if (!uuid.test(jobId)) return;
  const base = join(await folder(file), `.${jobId}.tmp`);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(base + suffix, { force: true });
}
function scalar(db: DatabaseSync, sql: string) {
  return Number(Object.values(db.prepare(sql).get() ?? {})[0]);
}
function revision(db: DatabaseSync) {
  return [
    scalar(db, "PRAGMA user_version"),
    scalar(db, "PRAGMA schema_version"),
    scalar(db, "SELECT coalesce(max(seq),0) FROM events"),
    scalar(db, "SELECT count(*) FROM records"),
    scalar(db, "SELECT count(*) FROM usage_turns"),
  ].join("/");
}
// The original search migration predates side questions, plans and goals.
// Mirror the newer store's visibility rules without editing canonical records.
function currentSearch(db: DatabaseSync, sql: string) {
  db.exec(sql);
  db.exec(`
    DELETE FROM search_text WHERE task IN (
      SELECT id FROM records WHERE bucket='tasks' AND body->>'$.sideOf' IS NOT NULL
    );
    INSERT OR REPLACE INTO search_text
      SELECT 'goals',id,id,body->>'$.goal.text',coalesce(body->>'$.updatedAt',0),NULL
      FROM records WHERE bucket='tasks' AND body->>'$.sideOf' IS NULL AND body->>'$.goal.text' IS NOT NULL;
    INSERT OR REPLACE INTO search_text
      SELECT 'entries',id,owner,coalesce(body->>'$.markdown',''),coalesce(body->>'$.at',0),NULL
      FROM records WHERE bucket='entries' AND body->>'$.kind'='plan'
        AND NOT coalesce(body->>'$.removed',0)
        AND owner IN (SELECT id FROM search_text WHERE bucket='tasks');
  `);
}
async function occupied(file: string) {
  const main = await regular(file);
  const wal = await regular(`${file}-wal`).catch(() => undefined);
  return main.size + (wal?.size ?? 0);
}
function healthy(db: DatabaseSync) {
  return db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok";
}
async function inspect(db: DatabaseSync, op: Operation): Promise<Plan> {
  const { file, kind, before } = op;
  const space = await statfs(file).catch(() => undefined);
  const free = space ? Math.floor(space.bsize * space.bavail) : undefined;
  const page = scalar(db, "PRAGMA page_size");
  const bytes = page * scalar(db, "PRAGMA page_count");
  const reusable = page * scalar(db, "PRAGMA freelist_count");
  const records = scalar(db, "SELECT count(*) FROM records WHERE bucket='tasks'");
  const expired = before
    ? Number(db.prepare("SELECT count(*) AS n FROM usage_turns WHERE at<?").get(before)?.n)
    : 0;
  const problems: Plan["problems"] = [];
  if (kind === "repair") {
    if (!healthy(db)) problems.push("integrity");
    if (
      !scalar(db, "SELECT count(*) FROM sqlite_master WHERE name='search_text' AND type='table'") ||
      scalar(db, "SELECT count(*) FROM search_text WHERE bucket='tasks'") !==
        scalar(
          db,
          "SELECT count(*) FROM records WHERE bucket='tasks' AND body->>'$.sideOf' IS NULL",
        )
    )
      problems.push("search");
  }
  if (kind !== "clean" && (free === undefined || free < bytes * 3 + 16 * 1024 * 1024))
    problems.push("space");
  return {
    planId: randomUUID(),
    kind,
    bytes,
    reusable,
    free,
    records,
    expired,
    problems,
    before,
    revision: revision(db),
  };
}
export async function createBackup(file: string) {
  const backupId = randomUUID();
  try {
    await backupFirst(file, backupId);
    return { backupId };
  } finally {
    await discardPartial(file, backupId).catch(() => {});
  }
}
async function backupFirst(file: string, jobId: string) {
  const dir = await folder(file, true);
  const temp = join(dir, `.${jobId}.tmp`);
  // A new private filename per job. A separate reader includes committed WAL pages
  // while the writer's IMMEDIATE transaction keeps the snapshot stable.
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    await backup(source, temp);
  } finally {
    source.close();
  }
  await regular(temp);
  const verify = new DatabaseSync(temp, { readOnly: true });
  try {
    if (!healthy(verify)) throw new Error("backup_failed");
  } finally {
    verify.close();
  }
  await rename(temp, join(await folder(file), `${jobId}.sqlite`));
}
export async function perform(op: Operation): Promise<Plan | Outcome> {
  const { file, expected, kind, jobId } = op;
  const original = await occupied(file);
  if (!uuid.test(jobId)) throw new Error("invalid_job");
  const db = new DatabaseSync(file, { readOnly: !expected, timeout: 150 });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const plan = await inspect(db, op);
    if (!expected) return plan;
    if (
      expected.before !== plan.before ||
      expected.kind !== kind ||
      plan.revision !== expected.revision
    )
      throw new Error("stale_plan");
    const problem = plan.problems.find((p) => p !== "search");
    if (problem) throw new Error(problem);
    if (kind === "clean") {
      let removed = 0;
      for (;;) {
        const count = pruneHours(db, op.before);
        removed += count;
        if (!count) break;
      }
      db.exec("PRAGMA optimize");
      return { removed };
    }
    if (kind === "repair") {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (revision(db) !== expected.revision) throw new Error("stale_plan");
        await backupFirst(file, jobId);
        currentSearch(db, op.searchSql);
        db.exec("REINDEX");
        if (
          !healthy(db) ||
          scalar(db, "SELECT count(*) FROM records WHERE bucket='tasks'") !== plan.records
        )
          throw new Error("integrity");
        db.exec("COMMIT");
        return { backupId: jobId };
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return { reclaimed: Math.max(0, original - (await occupied(file))) };
  } finally {
    db.close();
    if (expected && kind === "repair") await discardPartial(file, jobId).catch(() => {});
  }
}
