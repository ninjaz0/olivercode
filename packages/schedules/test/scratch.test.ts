import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scratchFolders } from "../src/index.ts";

test("临时目录只清理登记的、到期的原空文件夹，不能删任务、替换目录或后来写入的文件", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc4-scratch-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.now();
  const scratch = scratchFolders(root, join(root, "registry"), () => now);
  for (const name of ["empty", "busy", "changed", "legacy", "file", "race", "failed"]) {
    const path = join(root, name);
    await mkdir(path);
    if (name !== "legacy") await scratch.record(path);
  }
  await rename(join(root, "changed"), join(root, "moved"));
  await mkdir(join(root, "changed"));
  await writeFile(join(root, "file", "user"), "keep");
  const used = new Set([join(root, "busy")]);
  const release = async (dir: string) => {
    if (dir === join(root, "failed")) throw new Error("busy");
    if (dir === join(root, "race")) await writeFile(join(dir, "later"), "keep");
  };
  await scratch.clean(7, used, release);
  now += 8 * 86400000;
  await scratch.clean(0, used, release);
  assert.ok((await readdir(root)).includes("empty"));
  await scratch.clean(7, used, release);
  assert.deepEqual((await readdir(root)).sort(), [
    "busy",
    "changed",
    "failed",
    "file",
    "legacy",
    "moved",
    "race",
    "registry",
  ]);
});
