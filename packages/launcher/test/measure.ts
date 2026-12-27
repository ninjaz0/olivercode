import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { conptyStartup } from "../../terminal/src/conpty.ts";
import { launcher, windowsJob } from "../job.ts";

const root = resolve(import.meta.dirname, "../../../release/OliverCode/resources/app");
const exe = join(root, "oc-launch.exe");
const build = resolve(import.meta.dirname, "../dist", process.arch);
const ctrl = join(build, "console.exe");
const compat = join(build, "compat.exe");
const pty = createRequire(import.meta.url)(
  join(root, "node_modules/node-pty"),
);
assert.ok(readFileSync(exe).equals(readFileSync(launcher()!)));
const flags = {
  windowsHide: true,
  windowsVerbatimArguments: true,
  argv0: "oc-launch",
  timeout: 10000,
};
const temp = mkdtempSync(join(tmpdir(), "OC-console-"));
const pairs = (n: number) =>
  Array.from({ length: n }, (_, i) => (i % 2 ? [true, false] : [false, true])).flat();
function report(label: string, data: number[][]) {
  const sorted = data.map((a) => a.sort((x, y) => x - y));
  const medians = sorted.map((a) => a[Math.floor(a.length / 2)] as number);
  console.log(
    "OC-cost",
    label,
    "n",
    data[0]?.length,
    "direct",
    medians[0],
    "job",
    medians[1],
    "delta",
    Number(medians[1]) - Number(medians[0]),
    "samples",
    JSON.stringify(data),
  );
}
function launch(file: string, args: string[], guard: boolean) {
  const job = guard ? windowsJob(file, args) : undefined;
  const child = pty.spawn(job ? exe : file, job?.args ?? args, {
    name: "xterm-256color",
    cols: 90,
    rows: 24,
    env: process.env,
    cwd: temp,
    useConpty: true,
  });
  const flow = conptyStartup((data) => child.write(data));
  let output = "";
  const start = performance.now();
  let ready = 0;
  child.onData((s: string) => {
    flow.receive(s);
    output += s;
    if (!ready && output.includes("OC-FULLSCREEN")) {
      ready = performance.now() - start;
      child.resize(112, 33);
      child.write("\x03");
    }
  });
  const ended = new Promise<number>((res) =>
    child.onExit(({ exitCode }: { exitCode: number }) => {
      flow.finish();
      res(exitCode);
    }),
  );
  return {
    child,
    ended,
    job,
    get output() {
      return output;
    },
    get ready() {
      return ready;
    },
  };
}
function suspended() {
  const run = windowsJob(ctrl, ["fast"])!;
  const ok = spawnSync(compat, [run.args], flags);
  assert.equal(ok.status, 21);
  const blocked = windowsJob(process.execPath, [
    "-e",
    "require('node:fs').writeFileSync('forbidden','bad')",
  ])!;
  const failed = spawnSync(compat, [blocked.args], {
    ...flags,
    cwd: temp,
    env: { ...process.env, OC_TEST_DENY_BINDING: "1" },
  });
  assert.equal(failed.status, 1067);
  assert.equal(failed.stdout.length + failed.stderr.length, 0);
  assert.equal(existsSync(join(temp, "forbidden")), false);
  console.log("OC-compat suspended=21 denied=1067 childRan=false silent=true");
}
async function bench() {
  const times: number[][] = [[], []];
  for (const guard of pairs(31)) {
    const start = performance.now();
    const job = guard ? windowsJob(ctrl, ["fast"]) : undefined;
    const run = spawnSync(job ? exe : ctrl, job ? [job.args] : ["fast"], flags);
    assert.equal(run.status, 21);
    times[Number(guard)]?.push(Number((performance.now() - start).toFixed(2)));
  }
  report("spawn-exit", times);
  const conpty: number[][] = [[], []];
  for (const guard of pairs(7)) {
    const start = performance.now();
    const test = launch(ctrl, [], guard);
    const spawnTime = performance.now() - start;
    const rc = await test.ended;
    console.log(
      "OC-console",
      guard,
      rc,
      "start",
      test.ready + spawnTime,
      "ctrlC",
      test.output.includes("OC-CTRL-C"),
      "break",
      test.output.includes("OC-CTRL-BREAK"),
      "resize",
      test.output.includes("112x33"),
      "alt",
      test.output.includes("\x1b[?1049h"),
      "back",
      test.output.includes("\x1b[?1049l"),
    );
    assert.equal(rc, 37);
    assert.ok(
      test.output.includes("OC-CTRL-C") &&
        test.output.includes("OC-CTRL-BREAK") &&
        test.output.includes("112x33"),
    );
    conpty[Number(guard)]?.push(Number((test.ready + spawnTime).toFixed(2)));
  }
  report("conpty-fullscreen", conpty);
}
async function openWindows() {
  const pageTitle = "OliverCode-URL-Probe-71c9";
  const folder = join(temp, "OliverCode-Folder-Probe-71c9");
  mkdirSync(folder);
  const http = createServer((req, res) => {
    if (req.url === "/url" || req.url === "/edge") console.log("OC-request", req.url);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<title>${req.url === "/edge" ? "OliverCode-Edge-Probe-71c9" : pageTitle}</title>Test window`,
    );
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw Error("listen");
  const local = `http://127.0.0.1:${address.port}`;
  const edge = join(process.env["ProgramFiles(x86)"]!, "Microsoft/Edge/Application/msedge.exe");
  const desktop = process.env.SystemRoot!;
  const terminal = launch(join(desktop, "System32/cmd.exe"), ["/d", "/q"], true);
  const child = terminal.child;
  const sample = () => spawnSync(ctrl, ["windows"], { encoding: "utf8", windowsHide: true }).stdout;
  try {
    await delay(400);
    child.write(`start "" "${local}/url"\r`);
    await delay(1800);
    child.write(`start "" "${join(desktop, "explorer.exe")}" "${folder}"\r`);
    await delay(1500);
    if (existsSync(edge))
      child.write(
        `start "" "${edge}" --user-data-dir="${join(temp, "edge")}" --no-first-run --no-default-browser-check "${local}/edge"\r`,
      );
    await delay(5000);
    child.write(`"${ctrl}" windows\r`);
    await delay(1000);
    console.log(
      "OC-in-terminal",
      terminal.output
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
        .match(/OC-(visible|windows-sample)[a-zA-Z=0-9 -]+/g),
    );
    console.log(
      "OC-external-before",
      sample()
        .trim()
        .split("\n")
        .filter((l) => l.includes("OC-visible")),
    );
    await terminal.job?.stop(child.pid);
    await terminal.ended;
    await delay(1600);
    console.log(
      "OC-external-after",
      sample()
        .trim()
        .split("\n")
        .filter((l) => l.includes("OC-visible")),
    );
  } finally {
    http.close();
    http.closeAllConnections();
    spawnSync(ctrl, ["close"], { windowsHide: true });
    await delay(700);
  }
}

if (process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  throw Error("Requires disposable Windows CI");
let errors = 0;
for (const action of [suspended, bench, openWindows]) {
  try {
    await action();
  } catch (reason) {
    console.log("OC-probe-failed", action.name, (reason as Error).message.slice(0, 250));
    errors++;
  }
}
try {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
} catch {
  console.log("OC-profile still open on disposable runner");
}
assert.equal(errors, 0);
