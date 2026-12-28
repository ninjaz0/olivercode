import fs from "node:fs/promises";
import { basename, join } from "node:path";
import { AppSettings } from "@olivercode/contracts";
import { testingAgent } from "@olivercode/testing-agent";
import { openEngine } from "../src/index.ts";

const [root = "", gitPath = "", route, version = ""] = process.argv.slice(2);
const projectDir = join(root, "project");
const engine = await openEngine({
  dataDir: join(root, "data"),
  gitPath,
  copies: AppSettings.parse({ copies: { removeAfterDays: 7, prepareWhileTyping: true } }).copies,
  agents: new Map([["test", testingAgent(join(root, "agent"), { turns: [[{ op: "echo" }]] })]]),
});
if (route) {
  const unlink = fs.unlink;
  fs.unlink = async (path) => {
    await unlink(path);
    if (["one", "two"].includes(basename(String(path)))) process.exit(73);
  };
  const common = { commandId: "crash", taskId: "t" };
  if (route === "age" || route === "draft") {
    const then = Date.now() + 8 * 86_400_000;
    Date.now = () => then;
    await engine.request({ type: "cleanup", commandId: common.commandId });
  } else if (route === "cache")
    await engine.request({ ...common, type: "clean_copy_cache", version });
  else if (route === "delete") await engine.request({ ...common, type: "delete" });
  else
    await engine.request({
      ...common,
      type: "remove_copy",
      force: route === "force",
      cleanup: route === "manual",
    });
  throw new Error("expected the first unlink to stop this process");
}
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
