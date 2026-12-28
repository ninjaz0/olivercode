import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acpFactory } from "../../agents/src/acp.ts";
import { openEngine } from "../src/index.ts";

// Simulate abrupt death after the jobs table is empty and the service is parked.
const [root = "", gitPath = ""] = process.argv.slice(2);
const projectDir = join(root, "project");
const agent = acpFactory({
  id: "test",
  driverId: "claude",
  adapterVersion: "0.120.1",
  command: process.execPath,
  args: [fileURLToPath(new URL("./service-peer.mjs", import.meta.url)), "crash"],
  env: { HOME: root, USERPROFILE: root, ELECTRON_RUN_AS_NODE: "1" },
});
const engine = await openEngine({
  dataDir: join(root, "data"),
  gitPath,
  agents: new Map([["test", agent]]),
});
engine.subscribe((event) => {
  if (
    event.type === "task" &&
    event.task.state === "completed" &&
    event.task.backgroundCommands?.[0]?.port
  ) {
    writeFileSync(join(root, "ready"), String(event.task.backgroundCommands[0].port));
    process.exit(79);
  }
});
await engine.request({ type: "trust", projectDir, commandId: "trust" });
await engine.request({
  type: "create",
  taskId: "t",
  projectDir,
  commandId: "create",
  agentId: "test",
  text: "test",
});
