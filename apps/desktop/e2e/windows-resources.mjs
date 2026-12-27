import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const exe = NtExecutable.from(readFileSync(process.argv[2]), { ignoreCert: true });
const { entries } = NtExecutableResource.from(exe);
const groups = Resource.IconGroupEntry.fromEntries(entries);
assert.ok(groups.length);
const original = Data.IconFile.from(readFileSync("release/OliverCode.ico")).icons;
const raw = (icon) => {
  assert.ok(icon.isRaw());
  return Buffer.from(icon.bin);
};
for (const group of groups) {
  const actual = group.getIconItemsFromEntries(entries);
  assert.equal(actual.length, original.length);
  for (const { data } of original) {
    const item = actual.find(
      (value) => (value.width || 256) === data.width && (value.height || 256) === data.height,
    );
    assert.ok(item && raw(data).equals(raw(item)));
  }
  console.log(
    "OC-embedded-icons",
    group.id,
    "match ICO",
    actual.map((item) => item.width || 256).join(","),
  );
}

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { childEnvironment } from "../src/config.ts";

const path = process.argv[2];
for (const trial of ["plain", "userdir", "debug", "folders", "no-dev-flags"]) {
  const home = await mkdtemp(join(tmpdir(), "oc-raw-"));
  const root = await realpath(home);
  const data = join(root, "AppData/Roaming/OliverCode");
  const childEnv = {
    ...childEnvironment(home),
    CFFIXED_USER_HOME: home,
    APPDATA: join(home, "AppData/Roaming"),
    LOCALAPPDATA: join(home, "AppData/Local"),
    PATH: join(process.env.SystemRoot, "System32"),
  };
  if (trial !== "no-dev-flags")
    Object.assign(childEnv, {
      OLIVERCODE_DEV_PROFILE: "../invalid",
      OLIVERCODE_GIT: "unavailable",
      OLIVERCODE_ADAPTER_NODE: "unavailable",
    });
  if (trial === "folders")
    for (const dir of [childEnv.APPDATA, childEnv.LOCALAPPDATA])
      await mkdir(dir, { recursive: true });
  const args =
    trial === "plain"
      ? []
      : [
          `--user-data-dir=${join(root, "Chromium")}`,
          "--use-mock-keychain",
          "--password-store=basic",
        ];
  if (!["plain", "userdir"].includes(trial))
    args.unshift("--inspect=0", "--remote-debugging-port=0");
  const p = spawn(path, args, { cwd: root, env: childEnv, stdio: "pipe" });
  let err = "";
  p.stderr.on("data", (data) => {
    err += String(data);
  });
  p.stdout.resume();
  try {
    await wait(2800);
    const events = await readdir(join(data, "logs")).catch(() => []);
    const log = await Promise.all(events.map((f) => readFile(join(data, "logs", f), "utf8")));
    const flags = {
      exit: p.exitCode,
      app: existsSync(data),
      node: err.includes("Debugger listening"),
      browser: err.includes("DevTools listening"),
      open: log.join("").includes("window_open"),
      stderr: err
        .split("\n")
        .filter(
          (l) =>
            /Error:|FATAL:|Uncaught|Failed to|Cannot find|invalid_profile|not allowed/i.test(l) &&
            !/ws:\/\/|authorization|token|password|secret/i.test(l),
        )
        .map((l) => l.slice(0, 200))
        .slice(0, 3),
    };
    console.log("OC-raw", trial, JSON.stringify(flags));
    if (!flags.open && p.exitCode === null) {
      const observe = `
       $p=Get-Process -Id ${p.pid}
       Write-Output $p.MainWindowTitle
       if($p.MainWindowHandle -ne 0){
         Add-Type -AssemblyName UIAutomationClient
         $w=[System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
         $w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Select-Object -First 8
       }
     `;
      const ps = spawnSync(
        join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", observe],
        { encoding: "utf8", timeout: 5000 },
      );
      console.log("OC-window", trial, ps.stdout?.replaceAll(/\s+/g, " ").slice(0, 650));
    }
  } finally {
    if (p.exitCode === null && p.signalCode === null) {
      const exit = once(p, "exit");
      p.kill();
      await exit;
    }
    await rm(root, { force: true, recursive: true, maxRetries: 5 });
  }
}
