import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AppSettings } from "@olivercode/contracts";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { processState } from "../../../packages/engine/test/process-state.ts";
import { childEnvironment } from "../src/config.ts";
import { readLog } from "./fixture.ts";
import { speechTests } from "./speech.ts";
import { windowsJobs } from "./windows-jobs.ts";

const release = resolve(import.meta.dirname, "../../../release");
const mac = process.platform === "darwin";
const base = join(release, mac ? "OliverCode.app/Contents" : "OliverCode");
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
  const prefix = test.info().titlePath.includes("语音") ? "中文 用户-" : "oc-app-";
  home = await mkdtemp(join(tmpdir(), prefix));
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
      PATH: mac ? "/bin:/usr/sbin" : join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
      OLIVERCODE_DEV_PROFILE: "../invalid",
      OLIVERCODE_GIT: "unavailable",
      OLIVERCODE_ADAPTER_NODE: "unavailable",
    },
  };
}
async function launch(copy?: string) {
  desktop = await _electron.launch({
    ...launchOptions(),
    executablePath: copy ? join(copy, "OliverCode.exe") : executablePath,
  });
  // A packaged app does not wait for Playwright, and Node's inspector can run
  // this in the middle of Electron loading its own modules. Take the next turn.
  const identity = await desktop.evaluate(async (electron, project) => {
    await new Promise((resolve) => setImmediate(resolve));
    const { app, dialog, Notification } = electron;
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
      if (title === "使用我电脑上的 AI？") Reflect.set(globalThis, "modePrompt", options);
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
  expect(identity).toEqual({
    packaged: true,
    name: "OliverCode",
    data,
    code: copy ? join(copy, "resources/app") : code,
  });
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

speechTests(code, executablePath, () => ({ root, data, launch, page: () => page }));

test("首次打开、关窗、第二次启动唤回、开机启动、退出再开", async () => {
  if (process.platform === "win32") expect(existsSync(join(code, "oc-launch.exe"))).toBe(true);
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
  const mode = page.getByRole("switch", { name: "使用我电脑上的 AI" });
  await expect(mode).toHaveAttribute("aria-checked", "false");
  await mode.click();
  await expect
    .poll(() => app.evaluate(() => Reflect.get(globalThis, "modePrompt")))
    .toMatchObject({
      message: "使用我电脑上的 AI？",
      detail: expect.stringMatching(/Codex.*Claude Code.*自己的账号和额度/),
      defaultId: 0,
      cancelId: 0,
      buttons: ["取消", "使用本机 AI"],
    });
  await expect(mode).toHaveAttribute("aria-checked", "false");
  await expect(mode).toContainText("当前是模拟模式");
  await expect(page.getByText("没能切换 AI，请稍后再试。")).toHaveCount(0);
  await expect(
    page.evaluate(() => window.olivercode.settings.set({ realAI: true })),
  ).rejects.toThrow(/invalid_setting/);
  expect((await page.evaluate(() => window.olivercode.shell.info({}))).realAI).toBe(false);
  expect(existsSync(join(data, "ai-mode.json"))).toBe(false);
  expect(existsSync(join(data, "engine-real"))).toBe(false);
  await shot("02-AI设置");
  await quit(app);
  const recorded = await readLog(data);
  expect(recorded).toContain(" second_instance");
  expect(recorded).toContain(" engine_exit 0");
  expect(recorded).toContain(" stop");
  expect(recorded).not.toContain("_failed");
  expect((await saved()).launchAtLogin).toBe(false);
  await launch();
  await expect(button("选择文件夹")).toBeVisible();
});
test("自带 Git 保存快照，选文件夹、发任务、同意、核对并撤回", async () => {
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
  await quit(app);
  await expect.poll(() => processState(pid)).not.toBe("running");
});

for (let round = 1; round <= 20; round++) {
  test(`首次显示后立即退出 第 ${round} 次`, async () => {
    // Alternate app quit with window close when tray retention is disabled.
    // Always include zero, then sample the whole 0–3000 ms range.
    const closeWindow = round % 2 === 0;
    const delay = round === 1 ? 0 : randomInt(3001);
    if (closeWindow) {
      await mkdir(data, { recursive: true });
      await writeFile(join(data, "settings.json"), JSON.stringify({ keepInTray: false }));
    }
    const client = await _electron.launch(launchOptions());
    desktop = client;
    const child = client.process();
    // Both processes share the system's monotonic clock. The inspector and
    // browser connection can finish detaching after the child has exited.
    const now = () => Number(process.hrtime.bigint() / 1_000_000n);
    const exited = new Promise<number>((resolve) => child.once("exit", () => resolve(now())));
    const result = await client.evaluate(
      async (electron, { delay, closeWindow }) => {
        // See launch(): never look at a half-loaded BrowserWindow.
        await new Promise((resolve) => setImmediate(resolve));
        const { app, BrowserWindow, dialog } = electron;
        return new Promise<{
          pid?: number;
          prompts: number;
          start: number;
          willQuit: number;
          visible: boolean;
        }>((resolve) => {
          let prompts = 0;
          dialog.showMessageBox = async () => {
            prompts++;
            return { response: 0, checkboxChecked: false };
          };
          function watch(win: Electron.BrowserWindow) {
            const visible = win.isVisible();
            const begin = () => {
              const pid = app.getAppMetrics().find((p) => p.name === "OliverCode Engine")?.pid;
              setTimeout(() => {
                const start = Number(process.hrtime.bigint() / 1_000_000n);
                app.once("will-quit", (event) => {
                  const willQuit = Number(process.hrtime.bigint() / 1_000_000n);
                  event.preventDefault();
                  Reflect.set(globalThis, "stopped", true);
                  resolve({ pid, prompts, start, willQuit, visible });
                });
                if (closeWindow) win.close();
                else app.quit();
              }, delay);
            };
            if (visible) begin();
            else win.once("show", begin);
          }
          const win = BrowserWindow.getAllWindows()[0];
          if (win) watch(win);
          else app.once("browser-window-created", (_event, created) => watch(created));
        });
      },
      { delay, closeWindow },
    );
    const detach = now();
    await client.close();
    const end = await exited;
    const elapsed = end - result.start;
    desktop = undefined;
    const log = await readLog(data);
    console.log(
      `启动退出 #${round} ${closeWindow ? "关窗" : "退出"} ${result.visible ? "已显示" : "首次显示"} 延迟 ${delay} ms，退出 ${elapsed} ms，至 will-quit ${result.willQuit - result.start} ms，等待调试器 ${detach - result.willQuit} ms，解除连接至退出 ${end - detach} ms`,
    );
    if (elapsed >= 5000) console.log(log);
    expect(child.exitCode).toBe(0);
    expect(result.prompts).toBe(0);
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(5000);
    const { pid } = result;
    if (!pid) throw new Error("missing_engine_pid");
    await expect.poll(() => processState(pid)).not.toBe("running");
    expect(log).toContain(" window_open");
    expect(log).toMatch(/ engine_exit 0\n[^\n]+ stop\n/);
    expect(log).not.toMatch(/_failed| window_hidden/);
  });
}
if (process.platform === "win32")
  windowsJobs(base, async (dir) => {
    const app = await launch(dir);
    await button("开始").click();
    return {
      app,
      page,
      root,
      project,
      env: launchOptions().env,
      forget: () => {
        desktop = undefined;
      },
    };
  });
