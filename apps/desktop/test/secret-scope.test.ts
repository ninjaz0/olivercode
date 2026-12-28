import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { FlowRun, Schedule, Task } from "@olivercode/contracts";
import { dispatchedSecret } from "../src/secret-scope.ts";

test("任务仍保留定时或流程标记时，手动追问不能继承专用账号", async () => {
  const task = { taskId: "a", agentId: "test", projectDir: "dir", scheduleId: "job" } as Task;
  const schedule = {
    scheduleId: "job",
    agentId: "test",
    projectDir: "dir",
    title: "通知",
    lastRun: { taskId: "a", runId: "run", state: "waiting" },
  } as Schedule;
  const schedules = { list: async () => ({ schedules: [schedule] }) };
  const run = {
    flowId: randomUUID(),
    revision: 2,
    flow: {
      projectDir: "dir",
      definition: { title: "日报", steps: [{ id: "send", kind: "ai", title: "通知" }] },
    },
    receipts: [{ taskId: "a", token: "token", state: "sent", stepId: "send" }],
  } as FlowRun;
  const flows = { read: async () => run };
  const check = (id: string) => dispatchedSecret(task, id, schedules, flows);
  assert.equal((await check("run"))?.kind, "schedule");
  assert.equal(await check("followup"), undefined);
  task.flowRunId = randomUUID();
  assert.equal((await check("token"))?.id, `${run.flowId}/send`);
  assert.equal(await check("followup"), undefined);
  run.endedAt = 21;
  assert.equal(await check("token"), undefined);
});
