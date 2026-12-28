import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSettings, EngineEvent, type Request, Response } from "@olivercode/contracts";
import { assemble } from "../../../apps/desktop/src/assembly.ts";
import { gitPath, temporary } from "./fixture.ts";

test("desktop simulation grants file, terminal and project access only through the selected original", async (t) => {
  const { root, cleanup } = temporary(t);
  const projectDir = realpathSync.native(join(root, "project"));
  const dataDir = join(root, "simulation");
  const builtinDir = join(root, "builtin");
  for (const path of [dataDir, builtinDir]) mkdirSync(path);
  writeFileSync(join(projectDir, "document"), "bytes");
  const ready = Promise.withResolvers<string>();
  const app = await assemble(
    {
      dataDir,
      builtinDir,
      gitPath,
      ai: { mode: "simulation" },
      adapter: {
        id: "test",
        executable: process.execPath,
        script: fileURLToPath(new URL("../../testing-agent/src/child.ts", import.meta.url)),
      },
    },
    (push) => {
      if (push.service !== "engine") return;
      const event = EngineEvent.parse(push.event);
      if (event.type !== "task") return;
      if (event.task.state === "failed") ready.reject(new Error(event.task.reason));
      if (event.task.state === "awaiting_approval") ready.resolve(event.task.workDir);
    },
    new AbortController().signal,
  );
  assert.ok(app);
  cleanup.defer(() => app.close());
  const command = async (input: Request) =>
    Response.parse(
      await app.dispatch(
        { service: "engine", method: "request", input },
        input.type === "trust" ? { folder: projectDir } : {},
      ),
    );
  await command({ type: "trust", projectDir, commandId: "trust" });
  const dir = join(root, "user-selected");
  await app.dispatch({
    service: "settings",
    method: "set",
    input: { copies: AppSettings.parse({ copies: { dir } }).copies },
  });
  await command({
    type: "create",
    agentId: "test",
    taskId: "t",
    projectDir,
    commandId: "c",
    copy: {},
    text: "整理",
  });
  const workDir = await ready.promise;
  assert.equal(dirname(dirname(workDir)), realpathSync.native(dir));
  const grant = await command({ type: "project", projectDir: workDir });
  assert.ok(grant.type === "project" && grant.trusted && grant.projectDir === workDir);
  const files = () =>
    app.dispatch({
      service: "files",
      method: "read",
      input: { projectDir: workDir, path: "document" },
    });
  const terminal = () =>
    app.dispatch({ service: "terminal", method: "list", input: { projectDir: workDir } });
  assert.match(JSON.stringify(await files()), /bytes/);
  assert.deepEqual(await terminal(), { terminals: [] });
  await command({ type: "stop", taskId: "t", commandId: "stop" });
  await command({ type: "untrust", projectDir, commandId: "off" });
  await assert.rejects(files(), /untrusted_project/);
  await assert.rejects(terminal(), /untrusted_project/);
  await assert.rejects(command({ type: "project", projectDir: workDir }), /folder_not_selected/);
});
