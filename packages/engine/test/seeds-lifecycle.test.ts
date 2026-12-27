import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Tool } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { createTools } from "../../tools/src/index.ts";
import { internal } from "../../tools/src/storage.ts";
import { fixture, temporary } from "./fixture.ts";

const seed = { name: "模板", files: [{ path: "表格", data: Buffer.from("原件") }] };
const command = {
  type: "create",
  taskId: "t",
  agentId: "test",
  commandId: "start",
  text: "汇总",
  seedId: "template",
} as const;

test("prepared templates from the toolbox are released after copying, reuse, and a startup orphan sweep", async (t) => {
  let close = async () => {};
  const root = temporary(t, () => close());
  const userDir = join(root, "tools");
  const svc = createTools({ builtinDir: resolve(import.meta.dirname, "../../../tools"), userDir });
  close = () => svc.close();
  const tool = Tool.parse(
    (await svc.handlers.list({})).tools.find((t) =>
      t.files.some((f) => f.path === "汇总模板.xlsx"),
    ),
  );
  async function prepare() {
    const values = Object.fromEntries(tool.manifest.blanks.map((b) => [b.name, b.value || "测试"]));
    const result = await svc.handlers.prepare({ toolId: tool.toolId, values });
    assert.ok(result.seedId);
    return result.seedId;
  }
  const orphan = await prepare();
  const ids = () => readdirSync(join(userDir, internal, "seeds"));
  const f = await fixture(t, { turns: [[{ op: "echo" }], [{ op: "echo" }]] }, 3, root, {
    resolveSeed: svc.resolveSeed,
    releaseSeed: svc.releaseSeed,
    listSeeds: async () => ids(),
  });
  close = async () => {
    await f.engine.close();
    await svc.close();
  };
  assert.ok(!ids().includes(orphan));
  await f.trust();
  for (const id of ["one", "two"]) {
    const seedId = await prepare();
    const { name, files } = await svc.resolveSeed(seedId);
    const input = { ...command, taskId: id, commandId: id, seedId, projectDir: f.projectDir };
    await Promise.all([f.send(input), f.send(input)]);
    const result = await f.wait("completed", id);
    await t.waitFor(() => assert.ok(!ids().includes(seedId)));
    assert.deepEqual(readdirSync(f.projectDir), [name]);
    for (const file of files)
      assert.deepEqual(readFileSync(join(f.projectDir, name, file.path)), Buffer.from(file.data));
    assert.equal(result.task.summary?.files, id === "one" ? files.length : 0);
    assert.ok(
      result.entries.some(
        (e) =>
          e.kind === "message" && e.role === "assistant" && e.text.includes(JSON.stringify(name)),
      ),
    );
  }
});

test("a queued seed survives stop and restart, is only released once after explicit continuation", async (t) => {
  const released: string[] = [];
  const inventory = new Set<string>();
  const f = await fixture(t, { turns: [[{ op: "permission" }], [{ op: "echo" }]] }, 3, undefined, {
    resolveSeed: async (id) => {
      assert.ok(inventory.has(id));
      return seed;
    },
    listSeeds: async () => [...inventory],
    releaseSeed: async (id) => {
      released.push(id);
      inventory.delete(id);
    },
  });
  await f.trust();
  await f.create("busy");
  await f.wait("awaiting_approval", "busy");
  inventory.add(command.seedId);
  await f.send({ ...command, projectDir: f.projectDir });
  await f.wait("queued");
  await f.send({ type: "stop", taskId: "t", commandId: "stop" });
  inventory.add("unclaimed");
  await f.reopen();
  assert.deepEqual(released, ["unclaimed"]);
  assert.equal(trace(f.agentDir).filter((l) => l === "prompt").length, 1);
  await f.send({ type: "continue", taskId: "t", commandId: "continue" });
  const result = await f.wait("completed");
  assert.ok(
    result.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text.includes(seed.name),
    ),
  );
  await f.reopen();
  assert.deepEqual(released, ["unclaimed", command.seedId]);
  assert.equal(readFileSync(join(f.projectDir, seed.name, "表格"), "utf8"), "原件");
});

test("release failures survive a restart without an inventory and are retried by cleanup", async (t) => {
  const attempts: string[] = [];
  const f = await fixture(t, { turns: [[]] }, 3, undefined, {
    resolveSeed: async () => seed,
    releaseSeed: async (id) => {
      attempts.push(id);
      if (attempts.length <= 3) throw new Error("occupied");
    },
  });
  await f.trust();
  await f.send({ ...command, projectDir: f.projectDir });
  await f.wait("completed");
  await f.reopen();
  assert.deepEqual(attempts, [command.seedId, command.seedId]);
  const failed = await f.send({ type: "cleanup", commandId: "retry" });
  assert.ok(failed.type === "receipt" && failed.status === "failed");
  const done = await f.send({ type: "cleanup", commandId: "retry2" });
  assert.ok(done.type === "receipt" && done.status === "done");
  await f.reopen();
  assert.equal(attempts.length, 4);
  assert.ok(existsSync(join(f.projectDir, seed.name)));
});

test("a failed install stays retryable until the last owner deletes or abandons it", async (t) => {
  const released: string[] = [];
  const f = await fixture(t, { turns: [[]] }, 3, undefined, {
    resolveSeed: async () => {
      throw new Error("offline");
    },
    releaseSeed: async (id) => {
      released.push(id);
    },
  });
  const other = join(f.root, "other");
  mkdirSync(other);
  await f.trust();
  await f.trust(other);
  await Promise.all([
    f.send({ ...command, projectDir: f.projectDir }),
    f.send({ ...command, projectDir: other, taskId: "new", commandId: "new" }),
  ]);
  await f.wait("failed");
  await f.wait("failed", "new");
  await f.reopen();
  assert.deepEqual(released, []);
  await f.send({ type: "delete", taskId: "t", commandId: "remove" });
  assert.deepEqual(released, []);
  await f.send({ type: "send", taskId: "new", text: "新问题", commandId: "other" });
  await f.wait("completed", "new");
  assert.deepEqual(released, [command.seedId]);
});
