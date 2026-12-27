import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@olivercode/contracts";
import { type Engine, openEngine } from "@olivercode/engine";
import { testingAgent } from "@olivercode/testing-agent";

const root = await mkdtemp(join(tmpdir(), "olivercode-demo-"));
let engine: Engine | undefined;
try {
  const gitPath =
    process.argv[2] ??
    execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], {
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)[0];
  assert.ok(gitPath);
  const projectDir = join(root, "演示项目");
  const file = join(projectDir, "介绍.txt");
  await mkdir(projectDir);
  await writeFile(file, "原文\r\n");
  const fake = testingAgent(join(root, "script"), {
    turns: [
      [
        { op: "text", text: "准备更新介绍。" },
        { op: "tool" },
        { op: "permission" },
        { op: "question" },
        { op: "write", name: "介绍.txt", text: "你好，OliverCode！\r\n" },
        { op: "quota" },
        { op: "text", text: "更新完成。" },
      ],
    ],
  });
  const port = await openEngine({
    dataDir: join(root, "data"),
    gitPath,
    agents: new Map([["test", fake]]),
  });
  engine = port;
  const taskId = "demo";
  const completed = Promise.withResolvers<Task>();
  let state = "";
  const signal = AbortSignal.timeout(30000);
  signal.addEventListener("abort", () => completed.reject(new Error("演示超时")));
  const off = port.subscribe((event) => {
    if (event.type === "task" && state !== event.task.state) {
      state = event.task.state;
      console.log("任务", state);
      if (state === "completed") completed.resolve(event.task);
      else if (state === "failed") completed.reject(new Error(event.task.reason));
    }
    if (event.type !== "entry") return;
    const e = event.entry;
    if (e.kind === "message") console.log(e.role, e.text);
    if (e.kind === "approval" && e.approval.status === "pending") {
      console.log("模拟用户选择", e.approval.options[0]?.name);
      port
        .request({
          type: "approve",
          taskId,
          commandId: "approve",
          requestId: e.approval.requestId,
          optionId: "allow:1",
        })
        .catch(completed.reject);
    }
    if (e.kind === "question" && e.question.status === "pending") {
      console.log(e.question.message, "介绍.txt");
      port
        .request({
          type: "answer",
          taskId,
          commandId: "answer",
          requestId: e.question.requestId,
          answer: { name: "介绍.txt" },
        })
        .catch(completed.reject);
    }
  });
  await port.request({ type: "trust", commandId: "trust", projectDir });
  await port.request({
    type: "create",
    commandId: "create",
    agentId: "test",
    taskId,
    projectDir,
    text: "请更新介绍",
  });
  const { turnId } = await completed.promise;
  off();
  const diff = await port.request({ type: "diff", taskId, turnId, path: "介绍.txt" });
  assert.ok(diff.type === "diff");
  console.log("改动", diff.before?.trim(), "→", diff.after?.trim());
  await port.request({ type: "undo", taskId, turnId, commandId: "undo" });
  assert.equal(await readFile(file, "utf8"), "原文\r\n");
  console.log("已撤回并核对原文");
  await port.request({ type: "redo", taskId, turnId, commandId: "redo" });
  assert.equal(await readFile(file, "utf8"), "你好，OliverCode！\r\n");
  console.log("已恢复并核对改动");
} finally {
  try {
    await engine?.close();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
