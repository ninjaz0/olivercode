import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

const command = {
  type: "create",
  agentId: "test",
  taskId: "t",
  seedId: "seed",
  text: "使用工具",
  commandId: "create",
} as const;
const seed = {
  name: "工具",
  files: [
    { path: "表 格/内容.txt", data: Buffer.from("中文\r\n") },
    { path: "empty", data: Buffer.alloc(0) },
  ],
};
test("seed files are captured in the first turn, redo restores bytes, and undo only prunes empty seed folders", async (t) => {
  let copies = 0;
  const { trust, wait, send, projectDir, reopen } = await fixture(
    t,
    { turns: [[]] },
    3,
    undefined,
    {
      resolveSeed: async (id) => {
        assert.equal(id, "seed");
        copies++;
        return seed;
      },
    },
  );
  await trust();
  await Promise.all([send({ ...command, projectDir }), send({ ...command, projectDir })]);
  const { task } = await wait("completed");
  assert.equal(copies, 1);
  assert.equal(task.summary?.files, 2);
  const dir = join(projectDir, seed.name);
  const undo = { type: "undo", taskId: "t", turnId: task.turnId, commandId: "u" } as const;
  await reopen();
  await send(undo);
  assert.ok(!existsSync(dir));
  await send({ ...undo, type: "redo", commandId: "redo" });
  assert.equal(readFileSync(join(dir, "表 格", "内容.txt"), "utf8"), "中文\r\n");
  writeFileSync(join(dir, "kept"), "user");
  await send({ ...undo, commandId: "undo2" });
  assert.deepEqual(readdirSync(dir), ["kept"]);
});
for (const scenario of ["existing", "unsafe", "case", "ignored", "large"] as const)
  test(`refuse ${scenario} seed before launching a child`, async (t) => {
    const files =
      scenario === "unsafe"
        ? [{ path: "../outer", data: Buffer.alloc(0) }]
        : scenario === "case"
          ? [...seed.files, { path: "EMPTY", data: Buffer.alloc(0) }]
          : seed.files;
    const { trust, wait, send, projectDir, agentDir } = await fixture(
      t,
      { turns: [[]] },
      3,
      undefined,
      {
        resolveSeed: async () => ({ ...seed, files }),
        maxFileBytes: scenario === "large" ? 1 : 1000,
      },
    );
    const tool = join(projectDir, seed.name);
    if (scenario === "existing") {
      mkdirSync(tool);
      writeFileSync(join(tool, "empty"), "mine");
    }
    if (scenario === "ignored") writeFileSync(join(projectDir, ".gitignore"), "*.txt\r\n");
    await trust();
    await send({ ...command, projectDir });
    const result = await wait("failed");
    assert.equal(result.task.reason, scenario === "existing" ? "seed_exists" : "seed_unavailable");
    assert.deepEqual(trace(agentDir), []);
    assert.ok(!existsSync(join(projectDir, "outer")));
    if (scenario === "existing") assert.equal(readFileSync(join(tool, "empty"), "utf8"), "mine");
    else assert.ok(!existsSync(tool));
  });
