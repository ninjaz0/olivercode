import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { testingAgent } from "@olivercode/testing-agent";
import { openEngine } from "../src/index.ts";

const [root = "", gitPath = "", stage] = process.argv.slice(2);
const projectDir = join(root, "project");
const factory = testingAgent(join(root, "agent"), {
  turns:
    stage === "reply"
      ? [[{ op: "text", text: "接到了" }, { op: "hang" }]]
      : [[{ op: "tool" }, { op: "permission" }], [{ op: "text", text: "resumed" }]],
});
const engine = await openEngine({
  dataDir: join(root, "data"),
  gitPath,
  agents: new Map([["test", factory]]),
});
await engine.request({ type: "trust", projectDir, commandId: "trust" });
engine.subscribe((event) => {
  if (
    stage === "reply" &&
    event.type === "entry" &&
    event.entry.kind === "message" &&
    event.entry.role === "assistant"
  )
    process.exit(75);
  if (stage === "backup" && event.type === "task" && event.task.backingUp) process.exit(74);
  if (event.type === "task" && event.task.state === "awaiting_approval") {
    writeFileSync(join(projectDir, "agent"), "generated");
    process.exit(73);
  }
});
await engine.request({
  type: "create",
  commandId: "create",
  agentId: "test",
  taskId: "t",
  projectDir,
  text: "start",
});
