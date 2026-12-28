import assert from "node:assert/strict";
import test from "node:test";
import { fileHandles } from "../src/fileHandles.ts";

test("预览不跨窗口，页面重载时收回晚到的句柄", async () => {
  const key = { handle: "1", projectDir: "folder", path: "1", version: "one" };
  const open = { service: "files", method: "openPreview", input: key } as const;
  const read = { ...open, method: "readRange" };
  let closed = 0;
  const panel = fileHandles(async (call) => {
    if (call.method === "closePreview") closed++;
    return key;
  });
  const pending = panel.request(open);
  panel.reset();
  await assert.rejects(pending);
  assert.equal(closed, 1);
  await panel.request(open);
  await panel.request(read);
  await assert.rejects(fileHandles(async () => key).request(read));
  panel.reset();
  await assert.rejects(panel.request(read));
  assert.equal(closed, 2);
});
