import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { ComputerList } from "@olivercode/contracts";
import { gitPath, temporary } from "../../../packages/engine/test/fixture.ts";
import { assemble } from "../src/assembly.ts";

test("纯遥控启动不打开任务数据库、不提供入站配对，退出遥控的选择写入磁盘", async (t) => {
  const { root, cleanup } = temporary(t);
  const path = join(root, "controller.json");
  writeFileSync(path, "true");
  const signal = new AbortController();
  const service = await assemble(
    {
      dataDir: root,
      gitPath,
      builtinDir: resolve(import.meta.dirname, "../../../tools"),
      adapter: {
        id: "test",
        executable: process.execPath,
        script: resolve(import.meta.dirname, "../../../packages/testing-agent/src/child.ts"),
      },
      ai: { mode: "simulation" },
    },
    () => {},
    signal.signal,
  );
  assert.ok(service);
  cleanup.defer(async () => {
    signal.abort();
    await service.close();
  });
  await service.start();
  const overview = async () =>
    ComputerList.parse(
      await service.dispatch({ service: "computers", method: "overview", input: {} }),
    );
  assert.ok((await overview()).controller);
  assert.deepEqual(service.tasks, []);
  await assert.rejects(
    service.dispatch({ service: "remote", method: "status", input: {} }),
    /controller_only/,
  );
  await assert.rejects(
    service.dispatch({ service: "engine", method: "request", input: { type: "tasks" } }),
    /controller_only/,
  );
  await service.dispatch({ service: "computers", method: "controller", input: { enabled: false } });
  assert.equal((await overview()).nextController, false);
  assert.equal(JSON.parse(readFileSync(path, "utf8")), false);
  assert.ok(!existsSync(join(root, "engine", "engine.sqlite")));
});
