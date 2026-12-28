import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { EngineRequest as Request, TaskState } from "@olivercode/contracts";
import { type Script, testingAgent } from "@olivercode/testing-agent";
import { type EngineOptions, openEngine } from "../src/index.ts";

export const gitPath =
  execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)[0] ?? "";
export function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "engine-"));
  mkdirSync(join(root, "project"));
  // node:test runs after hooks in registration order. Use one LIFO stack
  // so SQLite and any other owners close before Windows removes the files.
  const cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  t.after(() => cleanup.disposeAsync());
  return { root, cleanup };
}
export async function fixture(
  t: TestContext,
  script: Script,
  concurrency = 3,
  existing?: ReturnType<typeof temporary>,
  extra: Partial<EngineOptions> = {},
) {
  const { root, cleanup } = existing ?? temporary(t);
  const projectDir = join(root, "project");
  const dataDir = join(root, "data");
  const agentDir = join(root, "agent");
  const options = {
    dataDir,
    gitPath,
    concurrency,
    agents: new Map([["test", testingAgent(agentDir, script)]]),
    ...extra,
  };
  let engine = await openEngine(options);
  cleanup.defer(() => engine.close());
  const send = (c: Request) => engine.request(c);
  const conversation = async (taskId = "t") => {
    const res = await send({ type: "conversation", taskId });
    assert.ok(res.type === "conversation");
    return res;
  };
  const wait = async (state: TaskState, taskId = "t") => {
    await t.waitFor(async () => assert.equal((await conversation(taskId)).task.state, state), {
      // Covers a real subprocess and two Git snapshots under parallel load.
      timeout: 30_000,
      interval: 15,
    });
    return conversation(taskId);
  };
  const trust = (folder = projectDir) =>
    send({ type: "trust", commandId: `trust-${folder}`, projectDir: folder });
  const create = (taskId = "t", folder = projectDir) =>
    send({
      type: "create",
      commandId: `create-${taskId}`,
      agentId: "test",
      projectDir: folder,
      taskId,
      text: "开始",
    });
  const reopen = async () => {
    await engine.close();
    engine = await openEngine(options);
  };
  return {
    send,
    conversation,
    wait,
    trust,
    create,
    root,
    projectDir,
    agentDir,
    reopen,
    get engine() {
      return engine;
    },
  };
}
