import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { savePaste } from "../src/paste.ts";

test("粘贴的日志每次独立生成，保留换行和 Unicode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oliver-paste-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const value = "日志😀\r\n".repeat(4096);
  const [a, b] = await Promise.all([savePaste(root, value), savePaste(root, value)]);
  assert.notEqual(a, b);
  assert.equal(await readFile(a, "utf8"), value);
});
