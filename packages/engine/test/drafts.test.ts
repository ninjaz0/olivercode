import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { DraftBody } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

test("草稿按版本写入，101 条暂存重开后可读，图片只存一份并回收孤儿", async (t) => {
  const f = await fixture(t, { turns: [] });
  const slot = { type: "draft", key: "main" } as const;
  const image = { id: "image", data: Buffer.from("only in the image file").toString("base64") };
  const content = {
    text: "留着",
    start: 0,
    end: 1,
    direction: "none" as const,
    scroll: 0,
    parts: [{ id: image.id, label: "图", mimeType: "image/png" }],
  };
  const body: DraftBody = {
    kind: "composer",
    ...content,
    stack: Array.from({ length: 101 }, () => content),
    settings: {},
  };
  const save = (revision: number) =>
    f.send({ ...slot, write: { revision, body, images: revision ? [] : [image] } });
  const [one, two] = await Promise.all([save(0), save(0)]);
  assert.ok(one.type === "draft" && one.revision === 1 && two.type === "draft" && two.conflict);
  const dir = join(f.root, "data", "draft-images");
  const names = await readdir(dir);
  assert.equal(names.length, 1);
  await save(1);
  assert.deepEqual(await readdir(dir), names);
  await writeFile(join(dir, crypto.randomUUID()), "orphan");
  await f.reopen();
  const read = await f.send(slot);
  assert.ok(read.type === "draft" && read.revision === 2);
  assert.deepEqual(read.body, body);
  assert.deepEqual(read.images, [image]);
  assert.deepEqual(await readdir(dir), names);
  assert.ok(!(await readFile(join(f.root, "data", "engine.sqlite"))).includes(image.data));
  await f.send({
    ...slot,
    write: { revision: 2, body: { ...body, text: "", parts: [], stack: [] }, images: [] },
  });
  assert.deepEqual(await readdir(dir), []);
  assert.ok((await save(1)).type === "draft");
  const empty = await f.send(slot);
  assert.ok(empty.type === "draft" && empty.revision === 3);
});
