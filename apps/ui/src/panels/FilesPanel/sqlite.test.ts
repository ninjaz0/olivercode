/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sqlite } from "./sqlite.ts";

test("SQLite 仅读取普通表，保留长整数和引号列名，BLOB 只返回长度", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "oc-preview-db-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "示例.db");
  const testDb = new DatabaseSync(file);
  try {
    testDb.exec(`CREATE TABLE "账本"("编""号" INTEGER, "图片" BLOB, "说明" TEXT);
    INSERT INTO "账本" VALUES (9007199254740993,X'1234','0012');
    CREATE VIEW "概览" AS SELECT * FROM "账本";`);
  } finally {
    testDb.close();
  }
  const data = await readFile(file);
  const db = await sqlite(new Blob([data]));
  const page = await db.sheet(0);
  assert.deepEqual(page.summary.sheets, [{ name: "账本" }]);
  assert.deepEqual(page.row(0), ['编"号', "图片", "说明"]);
  assert.deepEqual(page.row(1), ["9007199254740993", "[BLOB 2 B]", "0012"]);
  await assert.rejects(db.sheet(1));
  assert.deepEqual(await readFile(file), data);
  await assert.rejects(sqlite(new Blob(["not SQLite"])));
});
