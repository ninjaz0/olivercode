import assert from "node:assert/strict";
import { mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join, win32 } from "node:path";
import { test } from "node:test";
import { keyForRoot, physicalPath } from "@olivercode/snapshots";
import { trace } from "@olivercode/testing-agent";
import { overlaps, pathKey } from "../src/paths.ts";
import { editRelative } from "../src/permission.ts";
import { fixture } from "./fixture.ts";

test("the native Windows lookup unifies 8.3 and long roots before trust, queueing, permissions and private storage", async () => {
  const short = "C:/Users/RUNNER~1/PROJEC~1";
  const long = "c:/Users/runneradmin/Project Folder";
  const nativePaths = new Map([
    [win32.toNamespacedPath(short), win32.normalize(long)],
    [win32.toNamespacedPath(long), win32.normalize(long)],
    [win32.toNamespacedPath(`${short}/sub`), win32.normalize(`${long}/sub`)],
    [win32.toNamespacedPath("C:/Users/RUNNER~2/PROJEC~1"), "C:\\Users\\different\\Project Folder"],
  ]);
  const lookup = async (path: string) => {
    const result = nativePaths.get(path);
    assert.ok(result, path);
    return result;
  };
  const a = await physicalPath(short, "win32", lookup),
    b = await physicalPath(long, "win32", lookup);
  const child = await physicalPath(`${short}/sub`, "win32", lookup);
  const different = await physicalPath("C:/Users/RUNNER~2/PROJEC~1", "win32", lookup);
  const trusted = new Set([pathKey(a, "win32")]);
  assert.ok(trusted.has(pathKey(b, "win32")));
  assert.equal(keyForRoot(a, "win32"), keyForRoot(b, "win32"));
  assert.ok(overlaps(a, b, "win32") && overlaps(b, child, "win32"));
  assert.ok(!overlaps(different, b, "win32"));
  assert.equal(await editRelative(b, `${short}/新文件.txt`, "win32", lookup), "新文件.txt");
  assert.equal(await editRelative(b, `${short}/../outside`, "win32", lookup), undefined);
  assert.equal(await editRelative(b, "C:/Users/RUNNER~2/PROJEC~1/out", "win32", lookup), undefined);
  for (const external of [
    "D:/Users/RUNNER~1/PROJEC~1/out",
    "//server/share/Users/user/project/out",
  ]) {
    assert.equal(await editRelative(b, external, "win32", lookup), undefined);
  }
  assert.equal(await editRelative(b, "C:/Users/.claude/project/out", "win32", lookup), undefined);
  await assert.rejects(
    physicalPath(short, "win32", async () => win32.join(long, ".git", "objects")),
    /invalid_root/,
  );
});

test("aliases share one project and one queue, replacing a trusted folder with a link never transfers trust", async (t) => {
  const { trust, create, send, wait, conversation, root, projectDir, agentDir } = await fixture(t, {
    turns: [[{ op: "permission" }]],
  });
  const alias = join(root, "PROJEC~1");
  const kind = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(projectDir, alias, kind);
  await trust(alias);
  await trust(projectDir);
  const projects = await send({ type: "projects" });
  assert.ok(projects.type === "projects" && projects.projects.length === 1);
  await create();
  await wait("awaiting_approval");
  await create("next", alias);
  const queued = await conversation("next");
  assert.equal(queued.task.waitingFor, "t");
  assert.equal(pathKey(queued.task.workDir), pathKey(realpathSync.native(projectDir)));
  await send({ type: "stop", taskId: "next", commandId: "cancel2" });
  await send({ type: "stop", taskId: "t", commandId: "cancel" });
  const other = join(root, "another");
  mkdirSync(other);
  renameSync(projectDir, join(root, "original"));
  symlinkSync(other, projectDir, kind);
  const replaced = await send({ type: "project", projectDir });
  assert.ok(replaced.type === "project" && !replaced.trusted);
  await assert.rejects(create("replacement", projectDir), /untrusted_project/);
  await send({ type: "send", taskId: "t", text: "继续", commandId: "send" });
  assert.equal((await wait("failed")).task.folderMissing, true);
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 1);
});
