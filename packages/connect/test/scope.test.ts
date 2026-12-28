import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryVault } from "../../setup/src/secrets.ts";
import { switches } from "../src/scope.ts";
import { plans, storage } from "../src/store.ts";
import { fixture } from "./util.ts";

test("总开关、原文件夹、任务和单项开关逐层恢复；正在用的视图不改", async (t) => {
  const { machine, draft } = await fixture(t);
  const db = await storage(machine, memoryVault());
  t.after(() => db.close());
  const config = plans(
    db,
    () => ({}),
    () => {},
  );
  const { planId } = await config.preview({ draft });
  const key = await config.save({ planId, values: [] });
  const target = { kind: "server" as const, ...key };
  const api = switches(
    db,
    async (ctx) => ctx,
    () => "none",
    () => {},
  );
  await assert.rejects(api.change({ context: {}, choice: "on", target }));
  const { reviewId } = await config.probe(key);
  await config.accept({ ...key, reviewId });
  const folder = { projectDir: "C:\\Project" };
  const task = { projectDir: "c:/project/", taskId: "one" };
  await api.change({ context: {}, choice: "on", target });
  const old = await api.status(task);
  await api.change({ context: folder, choice: "off", target });
  assert.equal(old.servers[0]?.enabled, true);
  assert.equal((await api.status(task)).servers[0]?.enabled, false);
  await api.change({ context: task, choice: "on", target });
  await api.change({ context: task, choice: "off", target: { ...target, tool: "write" } });
  const now = (await api.status(task)).servers[0];
  assert.equal(now?.enabled, true);
  assert.deepEqual(
    now?.tools.map((t) => t.enabled),
    [true, false],
  );
  await api.change({ context: task, choice: "inherit", target });
  assert.equal((await api.status(task)).servers[0]?.enabled, false);
  await api.change({ context: task, choice: "off", target: { kind: "builtin", name: "history" } });
  assert.equal(
    (await api.status({ ...task, projectDir: "D:\\Other" })).builtins.find(
      (t) => t.name === "history",
    )?.enabled,
    true,
  );
});
