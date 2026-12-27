import { spawnSync } from "node:child_process";
import { join, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import {
  cpSync,
  readFileSync,
  writeFileSync,
  existsSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  realpathSync,
} from "node:fs";
import assert from "node:assert/strict";
import { windowsJob } from "../../../packages/launcher/job.ts";
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.platform !== "win32")
  throw Error("hosted Windows only");
const tools = resolve(import.meta.dirname, "../../../packages/launcher/dist/x64");
const probe = join(tools, "membership.exe");
const orig = resolve(import.meta.dirname, "../../../release/OliverCode");
const system = join(process.env.SystemRoot, "System32");
const helper = join(import.meta.dirname, "browser-open.cjs");
const installed = spawnSync(probe, ["installed"], { encoding: "utf8", windowsHide: true })
  .stdout.split(/\r?\n/)
  .filter((x) => x && existsSync(x));
const exe = { edge: "msedge.exe", chrome: "chrome.exe", firefox: "firefox.exe" };
console.log(
  "OC-installed",
  installed.map((x) => basename(x)),
);
const root = realpathSync(mkdtempSync(join(tmpdir(), "oc-browser-tests-")));
const dir = join(root, "应用");
const code = join(dir, "resources/app");
const fake = join(code, "fake.mjs"),
  worker = join(code, "worker.mjs");
cpSync(orig, dir, { recursive: true });
const agent = readFileSync(fake, "utf8"),
  engine = readFileSync(worker, "utf8");
const vite = resolve(import.meta.dirname, "../node_modules/vite/dist/node/index.js");
const plan = process.env.SCENARIOS!.split(" ");
let failures = 0;
for (const spec of plan) {
  const [mode, action] = spec.split(":");
  const browser = installed.find((p) => basename(p).toLowerCase() === (exe[mode] ?? exe.edge));
  if (["chrome", "firefox"].includes(mode) && !browser) {
    console.log("OC no installed", mode);
    continue;
  }
  const data = mkdtempSync(join(root, "case-"));
  mkdirSync(join(data, "项目"));
  for (const name of ["chrome.exe", "msedge.exe"]) copyFileSync(probe, join(data, "项目", name));
  writeFileSync(
    join(data, "config.json"),
    JSON.stringify({ mode, action, probe, dir, system, browser, vite }),
  );
  const hook = 'log("prompt");';
  assert.ok(agent.includes(hook));
  const args = JSON.stringify([helper, data]);
  const injected =
    '{const {spawn}=await import("node:child_process");spawn(' +
    JSON.stringify(process.execPath) +
    "," +
    args +
    ',{stdio:"ignore",windowsHide:true}).unref(); const {existsSync}=await import("node:fs");setInterval(()=>{if(existsSync(' +
    JSON.stringify(join(data, "exit")) +
    "))process.exit(29)},70);}";
  writeFileSync(
    fake,
    agent.replace(hook, () => hook + injected),
  );
  if (action.startsWith("login")) {
    const login = "...!demo && { loginCommand: (agentId) => getLogin(setup, agentId) }";
    const service = "const unsubscribe = [engine.subscribe";
    assert.ok(engine.includes(login) && engine.includes(service));
    const options = { file: process.execPath, args: [helper, data], cwdParent: data };
    const copy = engine
      .replace(login, () => "loginCommand: () => (" + JSON.stringify(options) + ")")
      .replace(
        service,
        () =>
          "services.terminal.handlers.create=({terminalId,cols,rows})=>services.terminal.handlers.login({terminalId,agentId:'test',cols,rows});" +
          service,
      );
    writeFileSync(worker, copy);
  } else writeFileSync(worker, engine);
  const job = windowsJob(process.execPath, [join(import.meta.dirname, "browser-trial.ts"), data]);
  const trial = spawnSync(join(tools, "outer.exe"), [job.args], {
    windowsHide: true,
    windowsVerbatimArguments: true,
    argv0: "oc-launch",
    timeout: action === "login-timeout" ? 680000 : 88000,
    stdio: "inherit",
  });
  console.log("OC-finished", spec, trial.status, trial.error?.code ?? "");
  if (trial.status !== 0) failures++;
}
try {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
} catch {
  console.log("OC-retry folder in disposable host");
}
assert.equal(failures, 0);
