import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { processState } from "../../engine/test/process-state.ts";
import { windowsJob } from "../job.ts";

const fixture = join(import.meta.dirname, "../dist", process.arch, "browser-test.exe");
if (process.platform === "win32" && (existsSync(fixture) || process.env.GITHUB_ACTIONS)) {
  test("收尾留下用户的浏览器和它自己的帮手，清除自动化、无窗口实例和冒名程序", async (t) => {
    assert.ok(existsSync(fixture), "请运行 node packages/launcher/build.ts --test");
    const root = await mkdtemp(join(tmpdir(), "作业 浏览器-"));
    const roles = [
      "visible",
      "renderer",
      "helper",
      "hidden",
      "automation",
      "profile",
      "headless",
      "impostor",
    ];
    const pids = new Map<string, number>();
    t.after(async () => {
      await writeFile(join(root, "done"), "");
      for (
        let i = 0;
        i < 80 && [...pids.values()].some((pid) => processState(pid) === "running");
        i++
      )
        await delay(25);
      await rm(root, { force: true, recursive: true, maxRetries: 8 });
    });
    const fake = join(root, "chrome.exe");
    await copyFile(fixture, fake);
    await copyFile(fixture, join(root, "helper.exe"));
    // Node ends its direct children together with itself, through a job of its own. Real tools
    // open a browser through the shell instead, so start these outside that job too.
    const program = `
      const {spawn}=require("node:child_process");
      const [app,fake]=process.argv.slice(1);
      for(const [role,...flags] of [["visible"],["hidden"],["automation","--enable-automation"],
          ["profile","--user-data-dir=tmp"],["headless","--headless=new"],["impostor"]])
        spawn(role==="impostor"?fake:app,["fixture",role,...flags],
          {stdio:"ignore",windowsHide:true,detached:true}).unref();
      setTimeout(()=>{},15000);
    `;
    const plan = windowsJob(process.execPath, ["-e", program, fixture, fake]);
    assert.ok(plan);
    const child = spawn(fixture, [plan.args], {
      cwd: root,
      windowsVerbatimArguments: true,
      argv0: "oc-launch",
      windowsHide: true,
      timeout: 12000,
      stdio: "ignore",
    });
    assert.ok(child.pid);
    const exit = once(child, "exit");
    for (let i = 0; i < 200 && pids.size < roles.length; i++) {
      for (const role of roles) {
        if (pids.has(role)) continue;
        const pid = Number(await readFile(join(root, role), "utf8").catch(() => ""));
        if (pid > 1) pids.set(role, pid);
      }
      await delay(25);
    }
    assert.equal(pids.size, roles.length);
    for (const pid of pids.values()) assert.equal(processState(pid), "running");
    await plan.stop(child.pid);
    assert.equal((await exit)[0], 1223);
    for (const [role, pid] of pids)
      assert.equal(
        processState(pid),
        ["visible", "renderer", "helper"].includes(role) ? "running" : "gone",
        role,
      );
  });
}
