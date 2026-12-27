import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
for (const scenario of ["unsafe", "case", "ignored", "large"] as const)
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
    if (scenario === "ignored") writeFileSync(join(projectDir, ".gitignore"), "*.txt\r\n");
    await trust();
    await send({ ...command, projectDir });
    const result = await wait("failed");
    assert.equal(result.task.reason, "seed_unavailable");
    assert.deepEqual(trace(agentDir), []);
    assert.ok(!existsSync(join(projectDir, "outer")));
    assert.ok(!existsSync(tool));
  });

test("a different folder is numbered, an identical copy is reused without changing or undoing the original", async (t) => {
  const { trust, wait, send, projectDir, reopen } = await fixture(
    t,
    {
      turns: [
        [{ op: "echo" }],
        [{ op: "echo" }, { op: "write", name: "output", text: "done" }],
        [{ op: "echo" }],
      ],
    },
    3,
    undefined,
    { resolveSeed: async () => seed },
  );
  const first = join(projectDir, seed.name);
  mkdirSync(first);
  writeFileSync(join(first, "empty"), "mine");
  await trust();
  async function run(id: string, folder: string) {
    await send({ ...command, taskId: id, commandId: id, seedId: id, projectDir });
    const result = await wait("completed", id);
    assert.equal(
      result.entries.find(
        (e) => e.kind === "message" && e.role === "user" && e.text === command.text,
      )?.kind,
      "message",
    );
    assert.ok(
      result.entries.some(
        (e) =>
          e.kind === "message" &&
          e.role === "assistant" &&
          e.text.startsWith(command.text) &&
          e.text.includes(JSON.stringify(folder)),
      ),
    );
    return { taskId: id, turnId: result.task.turnId };
  }
  const second = join(projectDir, "工具 2");
  await run("first", "工具 2");
  const path = join(second, "表 格", "内容.txt");
  const before = statSync(path, { bigint: true });
  await reopen();
  const id = await run("second", "工具 2");
  const after = statSync(path, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  const undo = await send({ type: "undo", commandId: "undo", ...id });
  assert.ok(undo.type === "receipt" && undo.status === "done");
  assert.ok(!existsSync(join(projectDir, "output")));
  assert.ok(!existsSync(join(projectDir, "工具 3")));
  assert.equal(readFileSync(path, "utf8"), "中文\r\n");
  assert.equal(readFileSync(join(first, "empty"), "utf8"), "mine");
  writeFileSync(join(second, "extra"), "user");
  const third = await run("third", "工具 3");
  const reverted = await send({ type: "undo", commandId: "undo3", ...third });
  assert.ok(reverted.type === "receipt" && reverted.status === "done");
  assert.ok(!existsSync(join(projectDir, "工具 3")));
  assert.equal(readFileSync(join(second, "extra"), "utf8"), "user");
});
test("an identical unowned tree stays untouched, unsafe or byte-different candidates never match", async (t) => {
  const { trust, send, wait, projectDir, root } = await fixture(
    t,
    { turns: [[{ op: "echo" }], [{ op: "echo" }]] },
    3,
    undefined,
    { resolveSeed: async () => seed },
  );
  const dir = join(projectDir, seed.name);
  mkdirSync(join(dir, "表 格"), { recursive: true });
  writeFileSync(join(dir, "表 格", "内容.txt"), "中文\r\n");
  writeFileSync(join(dir, "empty"), "");
  await trust();
  await send({ ...command, projectDir });
  const result = await wait("completed");
  assert.equal(result.task.summary?.files, 0);
  assert.deepEqual(readdirSync(projectDir), [seed.name]);
  assert.ok(
    result.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text.includes('"工具"'),
    ),
  );
  writeFileSync(join(dir, "表 格", "内容.txt"), "修改\r\n");
  const other = join(root, "outside");
  mkdirSync(join(other, "表 格"), { recursive: true });
  writeFileSync(join(other, "表 格", "内容.txt"), "中文\r\n");
  writeFileSync(join(other, "empty"), "");
  symlinkSync(other, join(projectDir, "工具 2"), process.platform === "win32" ? "junction" : "dir");
  await send({ ...command, projectDir, taskId: "new", commandId: "new", seedId: "new" });
  const next = await wait("completed", "new");
  assert.ok(
    next.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text.includes('"工具 3"'),
    ),
  );
  assert.equal(readFileSync(join(dir, "表 格", "内容.txt"), "utf8"), "修改\r\n");
  assert.equal(readFileSync(join(projectDir, "工具 3", "表 格", "内容.txt"), "utf8"), "中文\r\n");
});
