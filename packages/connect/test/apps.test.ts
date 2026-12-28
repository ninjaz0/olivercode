import assert from "node:assert/strict";
import { test } from "node:test";
import { Task } from "@olivercode/contracts";
import { applications } from "../src/apps.ts";

test("小界面只认原资源、任务、轮次和随机编号，停用即失效", async () => {
  const apps = applications();
  const task = Task.parse({
    taskId: "one",
    turnId: "r",
    projectDir: "d",
    workDir: "d",
    agentId: "a",
    createdAt: 1,
    updatedAt: 1,
    state: "running",
    quota: { kind: "unknown" },
  });
  const signal = new AbortController().signal;
  const peer = {
    rpc: async () => ({
      contents: [{ uri: "ui://result", mimeType: "text/html", text: "<details>数据</details>" }],
    }),
    clean: (s: string) => s,
    close: async () => {},
    closed: () => false,
    catalog: async () => ({ tools: [], skipped: 0 }),
  };
  assert.equal(await apps.snapshot(peer, "ui://other", signal, task, "a"), undefined);
  const appRef = await apps.snapshot(peer, "ui://result", signal, task, "a");
  assert.ok(appRef);
  const input = { taskId: "one", turnId: "r", appRef, dark: false };
  assert.match((await apps.showApp(input)).document ?? "", /数据/);
  await assert.rejects(apps.showApp({ ...input, taskId: "two" }));
  await assert.rejects(apps.showApp({ ...input, turnId: "other" }));
  apps.retire("a");
  await assert.rejects(apps.showApp(input));
});
