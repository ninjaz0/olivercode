import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { windowsJob } from "../job.ts";
const outer = resolve(import.meta.dirname, "../dist/x64/outer.exe");
const exe = resolve(import.meta.dirname, "../../../release/OliverCode/resources/app/oc-launch.exe");
const args = {
  argv0: "oc-launch",
  windowsVerbatimArguments: true,
  windowsHide: true,
  timeout: 10000,
};
function median(a: number[]) {
  return a.sort((a, b) => a - b)[Math.floor(a.length / 2)]!;
}
for (const mode of ["exit", "stop", "spawnExit"]) {
  const data: number[][] = [[], []];
  for (let i = 0; i < 22; i++) {
    for (const n of i % 2 ? [0, 1] : [1, 0]) {
      const cmd = n ? exe : outer;
      let t = performance.now();
      if (mode === "spawnExit") {
        const job = windowsJob(join(process.env.SystemRoot!, "System32/cmd.exe"), [
          "/d",
          "/c",
          "exit 21",
        ])!;
        const x = spawnSync(cmd, [job.args], args);
        assert.equal(x.status, 21);
      } else {
        const job = windowsJob(process.execPath, [
          "-e",
          'process.stdin.once("data",()=>process.exit(21));process.stdout.write("ready")',
        ])!;
        const child = spawn(cmd, [job.args], args),
          closed = once(child, "exit");
        await once(child.stdout, "data");
        t = performance.now();
        if (mode === "exit") child.stdin.write("x");
        else {
          const event = job.args.split(" ")[2]!;
          const stop = spawn(cmd, ["--stop", String(child.pid), event], {
            windowsHide: true,
            timeout: 6000,
          });
          assert.equal((await once(stop, "exit"))[0], 0);
        }
        assert.equal((await closed)[0], mode === "exit" ? 21 : 1223);
      }
      if (i > 0) data[n]!.push(+(performance.now() - t).toFixed(2));
    }
  }
  console.log(
    "OC-bench",
    mode,
    "before",
    median(data[0]!),
    "after",
    median(data[1]!),
    "samples",
    JSON.stringify(data),
  );
}
