import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { pathKey } from "../src/paths.ts";
import { fixture } from "./fixture.ts";

test("detect a missing drive before launch, relocate one task then all others, carry its backups and keep undo usable after cleanup", async (t) => {
  const { trust, create, send, wait, root, projectDir, agentDir, conversation, reopen } =
    await fixture(
      t,
      {
        turns: [
          [{ op: "write", name: "文件", text: "first" }],
          [{ op: "write", name: "other", text: "second" }],
        ],
      },
      1,
    );
  await trust();
  writeFileSync(join(projectDir, "文件"), "before");
  await create();
  const first = await wait("completed");
  const undo = { type: "undo", commandId: "undo", taskId: "t", turnId: first.task.turnId } as const;
  await send(undo);
  await create("s");
  await wait("completed", "s");
  const moved = join(root, "新位置");
  renameSync(projectDir, moved);
  await send({ type: "send", commandId: "gone", taskId: "s", text: "start" });
  assert.equal((await wait("failed", "s")).task.folderMissing, true);
  assert.equal(trace(agentDir).filter((l) => l === "prompt").length, 2);
  await reopen();
  assert.equal((await conversation()).task.folderMissing, true);
  const change = {
    type: "relocate",
    scope: "task",
    taskId: "t",
    projectDir: moved,
    commandId: "move",
  } as const;
  await assert.rejects(send(change), /untrusted_project/);
  await trust(moved);
  const result = await send(change);
  assert.ok(result.type === "receipt" && result.status === "done");
  assert.equal(pathKey((await conversation()).task.workDir), pathKey(realpathSync.native(moved)));
  assert.equal((await conversation("s")).task.folderMissing, true);
  await send({ ...change, commandId: "moveAll", taskId: "s", scope: "folder" });
  assert.equal(
    pathKey((await conversation("s")).task.workDir),
    pathKey(realpathSync.native(moved)),
  );
  await send({ type: "cleanup", commandId: "gc" });
  await reopen();
  const redo = await send({ ...undo, type: "redo", commandId: "redo" });
  assert.ok(redo.type === "receipt" && redo.status === "done");
  assert.equal(readFileSync(join(moved, "文件"), "utf8"), "first");
  await send({ ...undo, commandId: "back" });
  assert.equal(readFileSync(join(moved, "文件"), "utf8"), "before");
  assert.ok(!existsSync(projectDir));
  const stats = await send({ type: "storage" });
  assert.ok(
    stats.type === "storage" &&
      stats.databaseBytes > 0 &&
      stats.snapshotBytes > 0 &&
      stats.oldestSnapshotAt,
  );
});
