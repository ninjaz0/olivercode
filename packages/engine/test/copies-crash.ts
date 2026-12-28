import { join } from "node:path";
import { testingAgent } from "@olivercode/testing-agent";
import { openEngine } from "../src/index.ts";

const [root = "", gitPath = ""] = process.argv.slice(2);
const projectDir = join(root, "project");
const engine = await openEngine({
  dataDir: join(root, "data"),
  gitPath,
  agents: new Map([["test", testingAgent(join(root, "agent"), { turns: [[{ op: "echo" }]] })]]),
});
await engine.request({ type: "trust", commandId: "trust", projectDir });
engine.subscribe((event) => {
  if (event.type === "snapshot_progress" && event.progress.files > 0) process.exit(73);
});
await engine.request({
  type: "create",
  commandId: "create",
  projectDir,
  agentId: "test",
  taskId: "t",
  text: "run",
  copy: {},
});
