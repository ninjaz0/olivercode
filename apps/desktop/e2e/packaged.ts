import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AppSettings } from "@olivercode/contracts";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { processState } from "../../../packages/engine/test/process-state.ts";
import { childEnvironment } from "../src/config.ts";

const release = resolve(import.meta.dirname, "../../../release");
const mac = process.platform === "darwin";
const base =
  process.env.OC_PACK_ROOT ?? join(release, mac ? "OliverCode.app/Contents" : "OliverCode");
const executablePath = join(base, mac ? "MacOS/OliverCode" : "OliverCode.exe");
const code = join(base, mac ? "Resources" : "resources", "app");
let root: string;
let home: string;
let data: string;
let project: string;
let page: Page;
let desktop: ElectronApplication | undefined;
const errors: string[] = [];
const button = (name: string) => page.getByRole("button", { name, exact: true });
const shot = async (file: string) => {
  await page.screenshot({
    path: join(release, "screenshots", `${file}.png`),
    animations: "disabled",
  });
};
const saved = async () =>
  AppSettings.parse(JSON.parse(await readFile(join(data, "settings.json"), "utf8")));

test.beforeEach(async () => {
  // Preserve Windows TEMP's 8.3 spelling on input, and assert the canonical
  // name inside the app. macOS /var and /private/var also exercise this.
  home = await mkdtemp(join(tmpdir(), "oc-app-"));
  root = await realpath(home);
  data = join(root, mac ? "Library/Application Support" : "AppData/Roaming", "OliverCode");
  project = join(root, "活动准备");
  await mkdir(project);
  errors.length = 0;
});

function launchOptions() {
  return {
    executablePath,
    cwd: root,
    args: [
      `--user-data-dir=${join(root, "Chromium")}`,
      "--use-mock-keychain",
      "--password-store=basic",
    ],
    env: {
      ...childEnvironment(home),
      CFFIXED_USER_HOME: home,
      APPDATA: join(home, "AppData/Roaming"),
      LOCALAPPDATA: join(home, "AppData/Local"),
      GIT_CONFIG_GLOBAL: join(root, ".gitconfig"),
      GIT_CONFIG_SYSTEM: join(root, "system.gitconfig"),
      PATH: mac ? "/bin:/usr/sbin" : join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
      OLIVERCODE_DEV_PROFILE: "../invalid",
      OLIVERCODE_GIT: "unavailable",
      OLIVERCODE_ADAPTER_NODE: "unavailable",
    },
  };
}
async function launch() {
  desktop = await _electron.launch(launchOptions());
  const identity = await desktop.evaluate(({ app, dialog, Notification }, project) => {
    const changes: boolean[] = [];
    Reflect.set(globalThis, "loginChanges", changes);
    // Keep real startup items and the user's notification settings untouched.
    Object.defineProperties(app, {
      getLoginItemSettings: { value: () => ({ openAtLogin: changes.at(-1) ?? false }) },
      setLoginItemSettings: {
        value: ({ openAtLogin }: Electron.Settings) => changes.push(Boolean(openAtLogin)),
      },
    });
    Notification.isSupported = () => false;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      const title = (options ?? (_win as Electron.MessageBoxOptions)).message;
      const login = title === "允许 OliverCode 在开机时启动？";
      if (login) Reflect.set(globalThis, "askedLogin", true);
      return { response: login ? 1 : 0, checkboxChecked: false };
    };
    app.once("will-quit", (event) => {
      event.preventDefault();
      Reflect.set(globalThis, "stopped", true);
    });
    return {
      packaged: app.isPackaged,
      name: app.getName(),
      data: app.getPath("userData"),
      code: app.getAppPath(),
    };
  }, project);
  expect(identity).toEqual({ packaged: true, name: "OliverCode", data, code });
  console.log(
    "OC-identity",
    identity.packaged,
    identity.name,
    "exe length",
    executablePath.length,
    "data inside temporary AppData",
    data.startsWith(root),
  );
  page = await desktop.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await expect(page.getByRole("banner").getByText("模拟", { exact: true })).toBeVisible();
  return desktop;
}
async function quit(app: ElectronApplication, force = false) {
  if (force)
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("shutdown", { preventDefault() {} });
    });
  else await app.evaluate(({ app }) => app.quit());
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "stopped"))).toBe(true);
  await app.close();
  desktop = undefined;
}
test.afterEach(async () => {
  const info = test.info();
  try {
    if (desktop && info.status !== info.expectedStatus && page && !page.isClosed()) {
      console.log(
        (
          await page
            .locator("body")
            .ariaSnapshot({ timeout: 1000 })
            .catch(() => "")
        ).slice(-1700),
      );
    }
    if (desktop) await quit(desktop, true);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
    expect(existsSync(root)).toBe(false);
  }
  expect(errors).toEqual([]);
});

test("首次打开、关窗、第二次启动唤回、开机启动、退出再开", async () => {
  expect(existsSync(data)).toBe(false);
  if (process.platform === "win32") expect(existsSync(launchOptions().env.APPDATA)).toBe(false);
  const app = await launch();
  await expect(button("开始")).toBeEnabled();
  await shot("01-首次打开");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  const visible = () =>
    app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
    );
  await expect.poll(visible).toBe(0);
  const { args, cwd, env } = launchOptions();
  const second = spawn(executablePath, args, { cwd, env, stdio: "ignore", windowsHide: true });
  try {
    const [code] = await once(second, "exit");
    expect(code).toBe(0);
    await expect.poll(visible).toBe(1);
  } finally {
    if (second.exitCode === null && !second.signalCode) second.kill();
  }
  await button("开始").click();
  await button("设置").first().click();
  await button("通用").click();
  const login = page.getByRole("switch", { name: "开机时启动" });
  for (const enabled of [true, false]) {
    await login.click();
    await expect(login).toHaveAttribute("aria-checked", String(enabled));
    await expect.poll(async () => (await saved()).launchAtLogin).toBe(enabled);
  }
  expect(await app.evaluate(() => Reflect.get(globalThis, "askedLogin"))).toBe(true);
  expect(await app.evaluate(() => Reflect.get(globalThis, "loginChanges"))).toEqual([true, false]);
  await button("AI").click();
  await expect(page.getByText("模拟 AI", { exact: true }).first()).toBeVisible();
  await shot("02-AI设置");
  await quit(app);
  const logs = join(data, "logs");
  const recorded = (
    await Promise.all((await readdir(logs)).map((name) => readFile(join(logs, name), "utf8")))
  ).join("\n");
  expect(recorded).toContain(" second_instance");
  expect(recorded).toContain(" engine_exit 0");
  expect(recorded).toContain(" stop");
  expect(recorded).not.toContain("_failed");
  expect((await saved()).launchAtLogin).toBe(false);
  await launch();
  await expect(button("选择文件夹")).toBeVisible();
});
test("自带 Git 保存快照，选文件夹、发任务、同意、核对并撤回", async () => {
  const { env } = launchOptions();
  const git = join(code, "git/bin/git.exe");
  const cli = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    spawnSync(git, args, {
      cwd: project,
      env: { ...env, ...extra },
      input: Buffer.from("测试\r\n"),
      encoding: "utf8",
    });
  expect(spawnSync("git.exe", ["--version"], { cwd: root, env }).error).toMatchObject({
    code: "ENOENT",
  });
  await writeFile(env.GIT_CONFIG_SYSTEM, "[core]\n safecrlf = oc-bad-system\n");
  await writeFile(env.GIT_CONFIG_GLOBAL, "[core]\n autocrlf = oc-bad-user\n");
  for (const [bad, overrides] of [
    ["oc-bad-system", { GIT_CONFIG_GLOBAL: "NUL" }],
    ["oc-bad-user", { GIT_CONFIG_NOSYSTEM: "1" }],
  ] as const) {
    const control = cli(["hash-object", "--stdin"], overrides);
    console.log("OC-git-control", bad, control.status, control.stderr.trim());
    expect(control.status).not.toBe(0);
    expect(control.stderr).toContain(bad);
  }
  const app = await launch();
  await button("开始").click();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await page.getByRole("textbox").fill("请整理活动介绍");
  await button("发送").click();
  const approve = page.getByRole("button", { name: /^仅这一次/ });
  await expect(approve).toBeVisible();
  const result = join(project, "模拟结果.txt");
  expect(existsSync(result)).toBe(false);
  await shot("03-等待同意");
  await approve.click();
  await button("看改动").first().click();
  const panel = page.getByRole("complementary", { name: "改动" });
  await expect(panel).toContainText("模拟任务已完成。");
  expect(await readFile(result, "utf8")).toBe("模拟任务已完成。\r\n");
  await shot("04-查看改动");
  await panel.getByRole("button", { name: "撤回", exact: true }).click();
  await button("撤回 1 个文件").click();
  await expect.poll(() => existsSync(result)).toBe(false);
  await expect(panel.getByRole("button", { name: "恢复", exact: true })).toBeVisible();
  await shot("05-撤回后");
  await panel.getByRole("button", { name: "恢复", exact: true }).click();
  await page
    .getByRole("dialog", { name: "恢复上次撤回的改动？" })
    .getByRole("button", { name: "恢复" })
    .click();
  await expect.poll(() => readFile(result, "utf8").catch(() => "")).toBe("模拟任务已完成。\r\n");
  console.log("OC-git verified: PATH missing Git, system and user configs isolated, restored CRLF");
  await quit(app);
});
test("从打包目录载入工具箱、保存子进程、原生终端和转接器依赖", async () => {
  // Resolve files without importing the real adapters or executing their code.
  for (const [name, version] of [
    ["codex-acp", "2.16.1"],
    ["claude-agent-acp", "2.16.0"],
  ] as const) {
    const entry = join(code, "adapters/node_modules/@agentclientprotocol", name, "dist/index.js");
    expect(await realpath(entry)).toBe(entry);
    const lookup = createRequire(entry);
    const sdk = lookup.resolve
      .paths("@agentclientprotocol/sdk")
      ?.map((path) => join(path, "@agentclientprotocol/sdk/package.json"))
      .find(existsSync);
    if (!sdk) throw new Error("missing SDK");
    expect(sdk.startsWith(code)).toBe(true);
    expect(JSON.parse(await readFile(sdk, "utf8")).version).toBe(version);
    expect(lookup.resolve("zod").startsWith(code)).toBe(true);
  }
  const file = join(project, "项目介绍.txt");
  await writeFile(file, "原文");
  const app = await launch();
  await button("开始").click();
  await page.getByRole("banner").getByRole("button", { name: "工具箱" }).click();
  await button("整理发票").first().click();
  await page.getByRole("textbox", { name: "月份" }).fill("12 月");
  await shot("06-工具箱");
  await button("选择文件夹").click();
  await button("选其他文件夹").click();
  await button("开始做").click();
  await button("信任并开始做").click();
  await page.getByRole("button", { name: /^仅这一次/ }).click();
  await expect(button("看改动").first()).toBeVisible();
  expect(await readFile(join(project, "整理发票/汇总模板.xlsx"))).toEqual(
    await readFile(join(code, "tools/t1/汇总模板.xlsx")),
  );
  await button("文件").last().click();
  await button("项目介绍.txt").click();
  await button("直接改").click();
  await page.getByRole("textbox", { name: "文件内容" }).fill("保存新内容");
  await button("改好了").click();
  await expect.poll(() => readFile(file, "utf8")).toBe("保存新内容");
  await button("终端").click();
  await button("新开一个终端").first().click();
  await page.locator(".xterm-screen").click();
  await page.keyboard.type(
    mac
      ? 'PS1="$ "; printf "\\033[2J\\033[H"; echo "OliverCode $((6 * 7)) PID=$$"'
      : '[Console]::Clear(); [Console]::WriteLine("OliverCode $(6 * 7) PID=$PID")',
  );
  await page.keyboard.press("Enter");
  const rows = page.locator(".xterm-rows");
  await expect(rows).toContainText(/OliverCode 42 PID=\d+/);
  const pid = Number((await rows.textContent())?.match(/PID=(\d+)/)?.[1]);
  expect(pid).toBeGreaterThan(1);
  await shot("07-终端");
  const script = join(root, "foreground.cjs");
  await writeFile(script, branchScript);
  const command = [process.execPath, script, root, "foreground"]
    .map((x) => `'${x.replaceAll("'", "''")}'`)
    .join(" ");
  const roles = ["foreground", "normal", "detached", "branch", "leaf"];
  const states = async () => {
    const result: Record<string, string> = { shell: `${pid} ${processState(pid)}` };
    for (const role of roles) {
      const file = join(root, `${role}.pid`);
      if (!existsSync(file)) continue;
      const id = Number(await readFile(file, "utf8"));
      if (id > 1) result[role] = `${id} ${processState(id)}`;
    }
    return result;
  };
  const report = async (label: string) => {
    const since = Date.now();
    await new Promise((r) => setTimeout(r, 1000));
    const live = [];
    for (const kind of ["foreground", "normal", "detached", "leaf"]) {
      const beat = Number(await readFile(join(root, `${kind}.live`), "utf8").catch(() => ""));
      if (beat > since + 500) live.push(kind);
    }
    console.log(
      "OC-terminal",
      label,
      JSON.stringify(await states()),
      "new heartbeats",
      JSON.stringify(live),
    );
  };
  try {
    await page.keyboard.type(`& ${command}`);
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => {
        const s = await states();
        return roles.every((role) => s[role]?.endsWith(role === "branch" ? " gone" : " running"));
      })
      .toBe(true);
    await report("before");
    await button("关闭终端").click();
    await page.getByRole("dialog").getByRole("button", { name: "关闭终端", exact: true }).click();
    await expect.poll(() => processState(pid)).not.toBe("running");
    await report("after-close");
    await quit(app);
    await expect.poll(() => processState(pid)).not.toBe("running");
    await report("after-quit");
  } finally {
    await writeFile(join(root, "end"), "");
    await expect
      .poll(async () =>
        Object.entries(await states())
          .filter(([role]) => role !== "shell")
          .every(([, state]) => state.endsWith(" gone")),
      )
      .toBe(true);
    console.log("OC-terminal after-cleanup", JSON.stringify(await states()));
  }
});

test("长文件被打包版记录、撤回和恢复", async () => {
  const deep = join(project, ...Array(12).fill("二十个汉字和空格 准备目录 0123456789"));
  await mkdir(deep, { recursive: true });
  const longFile = join(deep, "活动 明细.txt");
  const before = "改前\r\n",
    after = "改后保持换行\r\n";
  console.log("OC-long file characters", longFile.length);
  expect(longFile.length).toBeGreaterThan(260);
  await writeFile(longFile, before);
  const app = await launch();
  await button("开始").click();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await page.getByRole("textbox").fill("请整理活动介绍");
  await button("发送").click();
  const approve = page.getByRole("button", { name: /^仅这一次/ });
  await expect(approve).toBeVisible();
  await writeFile(longFile, after);
  await approve.click();
  await button("看改动").first().click();
  const panel = page.getByRole("complementary", { name: "改动" });
  await expect(panel).toContainText("活动 明细.txt");
  await panel.getByRole("button", { name: "撤回", exact: true }).click();
  await button("撤回 2 个文件").click();
  await expect.poll(() => readFile(longFile, "utf8")).toBe(before);
  await panel.getByRole("button", { name: "恢复", exact: true }).click();
  await page
    .getByRole("dialog", { name: "恢复上次撤回的改动？" })
    .getByRole("button", { name: "恢复" })
    .click();
  await expect.poll(() => readFile(longFile, "utf8")).toBe(after);
  console.log("OC-long original, changed, undo and restore verified", longFile.length);
  await quit(app);
});
// Events are observed only on the runner's disposable copy of the simulated adapter.
// Leaves can exit via a file in the test folder and have a hard lifetime limit.
const branchScript = `
const fs = require("node:fs");
const path = require("node:path");
const {spawn}=require("node:child_process");
const [dir,kind]=process.argv.slice(2);
const mark=(file)=>path.join(dir,file);
fs.writeFileSync(mark(kind+".pid"),String(process.pid));
if(kind==="foreground"){
  for(const kind of ["normal","detached","branch"]){
    spawn(process.execPath,[__filename,dir,kind],{stdio:"ignore",detached:kind==="detached",windowsHide:true}).unref();
  }
}
if(kind==="branch"){
  spawn(process.execPath,[__filename,dir,"leaf"],{stdio:"ignore",detached:true,windowsHide:true}).unref();
} else {
  const end=Date.now()+20000;
  const pulse=()=>{
    if(!fs.existsSync(dir)||fs.existsSync(mark("end"))||Date.now()>end) process.exit(0);
    fs.writeFileSync(mark(kind+".live"),String(Date.now()));
  };
  pulse();
  setInterval(pulse,100);
}
`;
for (const action of ["stop", "quit", "early-root"]) {
  test(`记录测试进程的退出顺序 ${action}`, async () => {
    const entry = join(code, "fake.mjs");
    const source = await readFile(entry, "utf8");
    const branch = join(root, "helper.cjs");
    await writeFile(branch, branchScript);
    const probe = `{
      const {spawn}=await import("node:child_process");
      const {writeFileSync, existsSync}=await import("node:fs");
      const {join}=await import("node:path");
      const dir=${JSON.stringify(root)};
      writeFileSync(join(dir,"adapter.pid"),String(process.pid));
      for(const kind of ["normal","detached","branch"]){
        spawn(process.execPath,[${JSON.stringify(branch)},dir,kind],{stdio:"ignore",detached:kind==="detached",windowsHide:true}).unref();
      }
      setInterval(()=>{if(existsSync(join(dir,"exit-root")))process.exit(29)},50).unref();
    }\n`;
    const roles = ["adapter", "normal", "detached", "branch", "leaf"];
    const states = async () => {
      const result: Record<string, string> = {};
      for (const role of roles) {
        const file = join(root, `${role}.pid`);
        if (!existsSync(file)) continue;
        const pid = Number(await readFile(file, "utf8"));
        if (pid > 1) result[role] = `${pid} ${processState(pid)}`;
      }
      return result;
    };
    const hook = 'log("prompt");';
    expect(source.split(hook)).toHaveLength(2);
    await writeFile(
      entry,
      source.replace(hook, () => hook + probe),
    );
    try {
      const app = await launch();
      await expect(button("开始")).toBeEnabled();
      await button("开始").click();
      await button("选择文件夹").click();
      await button("其他文件夹").click();
      await button("信任").click();
      await page.getByRole("textbox").fill("检查停止");
      await button("发送").click();
      await expect(page.getByRole("button", { name: /^仅这一次/ })).toBeVisible();
      const stop = page.locator(".oc-task-head").getByRole("button", { name: "停止" });
      await expect(stop).toBeVisible();
      await expect
        .poll(async () => {
          const s = await states();
          return (
            roles.every((role) => s[role]?.endsWith(role === "branch" ? " gone" : " running")) &&
            ["normal", "detached", "leaf"].every((k) => existsSync(join(root, `${k}.live`)))
          );
        })
        .toBe(true);
      console.log("OC-tree", action, "before", JSON.stringify(await states()));
      if (action === "quit") {
        await app.evaluate(({ app }) => app.quit());
        await page
          .getByRole("dialog", { name: "退出 OliverCode？" })
          .getByRole("button", { name: "退出" })
          .click();
        await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "stopped"))).toBe(true);
        await app.close();
        desktop = undefined;
      } else {
        if (action === "stop") await stop.click();
        else await writeFile(join(root, "exit-root"), "");
        await expect(stop).toHaveCount(0);
      }
      const check = async (label: string) => {
        const since = Date.now();
        await new Promise((r) => setTimeout(r, 1000));
        const live = [];
        for (const kind of ["normal", "detached", "leaf"]) {
          const beat = Number(await readFile(join(root, `${kind}.live`), "utf8").catch(() => ""));
          if (beat > since + 500) live.push(kind);
        }
        console.log(
          "OC-tree",
          action,
          label,
          JSON.stringify(await states()),
          "new heartbeats",
          JSON.stringify(live),
        );
      };
      await check("after-action");
      if (action !== "quit") {
        await quit(app);
        await check("after-exit");
      }
    } finally {
      console.log("OC-tree", action, "before-cleanup", JSON.stringify(await states()));
      await writeFile(join(root, "end"), "");
      await writeFile(entry, source);
      await expect
        .poll(async () =>
          Object.entries(await states())
            .filter(([role]) => role !== "adapter")
            .every(([, state]) => state.endsWith(" gone")),
        )
        .toBe(true);
      console.log("OC-tree", action, "after-cleanup", JSON.stringify(await states()));
    }
  });
}
