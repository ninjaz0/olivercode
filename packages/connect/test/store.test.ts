import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { memoryVault } from "../../setup/src/secrets.ts";
import { lookup, plans, storage } from "../src/store.ts";
import { fixture } from "./util.ts";

test("预览和保存都不启动，确认试连后另核对工具说明，密钥不落盘", async (t) => {
  const { machine, draft, dir, trace } = await fixture(t);
  const db = await storage(machine, memoryVault());
  t.after(() => db.close());
  const api = plans(
    db,
    () => ({}),
    () => {},
  );
  const preview = await api.preview({ draft: { ...draft, fields: [{ name: "VALUE" }] } });
  const input = { planId: preview.planId, values: [{ name: "VALUE", value: "sample-key" }] };
  const key = await api.save(input);
  await assert.rejects(api.save(input));
  assert.equal(existsSync(trace), false);
  assert.equal(lookup(db.present(), key).catalog, undefined);
  const review = await api.probe(key);
  assert.equal(existsSync(trace), true);
  assert.equal(lookup(db.present(), key).catalog, undefined);
  await api.accept({ ...key, reviewId: review.reviewId });
  await assert.rejects(api.accept({ ...key, reviewId: review.reviewId }));
  assert.equal(lookup(db.present(), key).catalog?.length, 2);
  assert.doesNotMatch(
    await readFile(join(dir, "connect.json"), "utf8"),
    /sample-key|private diagnostics/,
  );
  await writeFile(`${trace}.changed`, "");
  const updated = await api.probe(key);
  assert.equal(lookup(db.present(), key).changed, true);
  assert.equal(lookup(db.present(), key).catalog?.[0]?.description, "查找文章");
  await api.accept({ ...key, reviewId: updated.reviewId });
  assert.equal(lookup(db.present(), key).changed, false);
  assert.equal(lookup(db.present(), key).catalog?.[0]?.description, "说明改变");
  const stale = await api.preview({ draft, replace: key });
  await api.remove(key);
  await assert.rejects(api.save({ planId: stale.planId, values: [] }));
});
