import { join } from "node:path";
import { testingAgent } from "@olivercode/testing-agent";
import { openEngine } from "../src/index.ts";

const [root = "", gitPath = "", stage] = process.argv.slice(2);
const projectDir = join(root, "project");
const agent = testingAgent(join(root, "agent"), {
  turns: [
    stage === "accept" ? [{ op: "exitPlan", text: "按方案做" }] : [],
    [{ op: "marker", value: "MET" }],
  ],
});
const engine = await openEngine({
  dataDir: join(root, "data"),
  gitPath,
  agents: new Map([["test", agent]]),
});
await engine.request({ type: "trust", commandId: "trust", projectDir });
engine.subscribe((e) => {
  if (e.type !== "task") return;
  const task = e.task;
  if (stage === "accept" && task.planReady)
    void engine.request({
      type: "accept_plan",
      entryId: task.planReady,
      taskId: "t",
      commandId: "accept",
    });
  if (stage === "between" && task.state === "completed" && task.goal?.state === "active")
    process.exit(76);
  if (stage === "met" && task.goal?.state === "met") process.exit(76);
  if ((stage === "queued" || stage === "accept") && task.state === "queued" && task.sessionId)
    process.exit(76);
});
await engine.request({
  type: "create",
  taskId: "t",
  commandId: "start",
  agentId: "test",
  text: "先检查",
  projectDir,
  ...(stage === "accept" ? { mode: "plan" } : { goal: { text: "表格整理好" } }),
});
