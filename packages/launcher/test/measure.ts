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
const pty = createRequire(import.meta.url)(join(root, "node_modules/node-pty"));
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
async function openWindows() {
  const folder = join(temp, "OliverCode-Folder-Probe-71c9");
  mkdirSync(folder);
  const beats = new Map<string, number>();
  const http = createServer((req, res) => {
    const name = req.url?.slice(1);
    if (!name || !/^(beat-)?(ps|cmd|outside|reuse)$/.test(name)) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (name.startsWith("beat-")) {
      beats.set(name.slice(5), Date.now());
      res.writeHead(204);
      res.end();
      return;
    }
    console.log("OC-request", name);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<title>OliverCode-URL-Probe-71c9</title><script>function tick(){fetch('/beat-${name}',{cache:'no-store'})}tick();setInterval(tick,200)</script>Loopback test ${name}`,
    );
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw Error("listen");
  const local = `http://127.0.0.1:${address.port}`;
  const cmd = join(process.env.SystemRoot!, "System32/cmd.exe");
  const ps = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const snapshot = () =>
    spawnSync(ctrl, ["windows"], { windowsHide: true, encoding: "utf8" })
      .stdout.split("\n")
      .filter((l) => l.includes("OC-visible"));
  const beat = (since: number) => [...beats].filter(([, at]) => at > since).map(([k]) => k);
  try {
    for (const name of ["ps", "reuse"]) {
      if (name === "reuse") {
        const outside = spawnSync(cmd, ["/d", "/s", "/c", `"start "" "${local}/outside""`], {
          windowsVerbatimArguments: true,
          windowsHide: true,
          timeout: 8000,
        });
        console.log("OC-outside", outside.status);
        await delay(5500);
      }
      const s = [
        "Write-Host OC-ENTER",
        `start '${local}/${name}'`,
        `start '${folder}'`,
        "Start-Sleep 4",
        `& '${ctrl}' windows`,
        ...(name === "ps" ? [`& '${cmd}' /d /c 'start "" "${local}/cmd"'`] : []),
        "Start-Sleep 4",
        `& '${ctrl}' windows`,
        "Write-Host OC-END",
        "Start-Sleep 30",
      ].join("; ");
      const term = launch(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", s], true);
      for (let i = 0; i < 160 && !term.output.includes("OC-END"); i++) await delay(125);
      console.log(
        "OC-observe",
        name,
        JSON.stringify(
          term.output
            .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
            .match(/OC-(visible|windows-sample|ENTER|END)[a-zA-Z=0-9 -]*/g),
        ),
      );
      console.log("OC-before", name, beat(Date.now() - 3700), snapshot());
      await term.job!.stop(term.child.pid);
      await term.ended;
      const cut = Date.now() + 300;
      await delay(4500);
      console.log("OC-after", name, beat(cut), snapshot());
      assert.ok(term.output.includes("OC-END") && term.output.includes("ownMember=1"));
    }
  } finally {
    http.close();
    http.closeAllConnections();
    spawnSync(ctrl, ["close"], { windowsHide: true });
    await delay(400);
  }
}
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw Error("hosted only");
try {
  await openWindows();
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
