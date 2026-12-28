import assert from "node:assert/strict";
import test from "node:test";
import { DraftBody } from "@olivercode/contracts";
import { DraftStore, message } from "../../composer/draft.ts";
import { tooLong } from "../../composer/limits.ts";
import { anchored, locateQuote, quoted } from "./citations.ts";

test("原句重复时只认所选位置和上下文，不迁移到别处", () => {
  const text = "前一处。前一处。后文";
  const source = anchored(text, 4, 3);
  assert.deepEqual(locateQuote(text, source), { start: 4, end: 7 });
  assert.equal(locateQuote(text.slice(4), source), undefined);
  assert.equal(locateQuote(text.replace("后文", "有变"), source), undefined);
});
test("引用含来源、意见，暂存、恢复、入库时保留，发言只给公开文字", () => {
  const d = new DraftStore();
  const q = quoted({
    taskId: "private",
    entryId: "e",
    turnId: "t",
    ...anchored("句子\n代码", 0, 5),
  });
  const part = { ...q, comment: "意见", reference: `${q.reference}\n意见` };
  d.add(part);
  d.stash();
  const result = DraftBody.parse({ kind: "composer", ...d.get() });
  assert.equal(result.kind, "composer");
  assert.deepEqual(result.stack[0]?.parts, [part]);
  d.restore();
  assert.equal(message(d.get()).text, part.reference);
  assert.ok(!message(d.get()).text.includes("private"));
  d.insert("中".repeat(120000));
  assert.equal(tooLong(message(d.get()).text), true);
});
