import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { processState } from "../../engine/test/process-state.ts";
import { launcher, windowsJob, windowsWord } from "../job.ts";

test("Windows 参数按 CRT 保留空串、引号和结尾反斜杠", () => {
  assert.equal(windowsWord(""), '""');
  assert.equal(windowsWord('内"引号'), '"内\\"引号"');
  assert.equal(windowsWord("目录 \\"), '"目录 \\\\"');
});

if (process.platform === "win32" && (launcher() || process.env.GITHUB_ACTIONS)) {
  const plan = (args: string[]) => {
    const job = windowsJob(process.execPath, args);
    assert.ok(job, "请先运行 node packages/launcher/build.ts");
    return job;
  };
  const options = { windowsVerbatimArguments: true, argv0: "oc-launch", windowsHide: true };
  test("Windows Job 透传二进制、长参数和退出码，无额外输出", () => {
    const args = ["", "中文 空格", "尾\\", '"引号 和 空格"', 'a\\"b', "中".repeat(24000)];
    const code =
      'const fs=require("node:fs");process.stdout.write(fs.readFileSync(0)); process.stderr.write(JSON.stringify(process.argv.slice(1)));process.exitCode=37';
    const job = plan(["-e", code, "--", ...args]);
    const input = Buffer.from([0, 13, 10, 0xff, 0, 0x1b, 0x7f]);
    const r = spawnSync(job.file, [job.args], { ...options, input, timeout: 10000 });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 37);
    assert.deepEqual(r.stdout, input);
    assert.equal(r.stderr.toString(), JSON.stringify(args));
    const invalid = spawnSync(job.file, ["bad", "arguments"], options);
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.stdout.length + invalid.stderr.length, 0);
  });

  test("Job 可嵌套，根先退也结束脱离的后代", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "作业 测试-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const marker = join(root, "ready");
    const child = join(root, "子 进程.cjs");
    await writeFile(
      child,
      'require("node:fs").writeFileSync(process.argv[2],String(process.pid));setTimeout(()=>{},15000)',
    );
    const program =
      'const fs=require("node:fs");require("node:child_process").spawn(process.execPath,process.argv.slice(1),{detached:true,stdio:"ignore",windowsHide:true}).unref();setInterval(()=>{if(fs.existsSync(process.argv[2]))process.exit(42)},20)';
    const inner = plan(["-e", program, child, marker]);
    const outer = windowsJob(inner.file, inner.args);
    assert.ok(outer);
    const run = spawn(outer.file, [outer.args], { ...options, stdio: "ignore", timeout: 10000 });
    assert.equal((await once(run, "exit"))[0], 42);
    const pid = Number(await readFile(marker, "utf8"));
    assert.ok(pid > 1);
    for (let i = 0; i < 100 && processState(pid) === "running"; i++) await delay(10);
    assert.equal(processState(pid), "gone");
  });
}
