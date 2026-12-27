import { spawn } from "node:child_process";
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

if (process.platform === "win32" && process.env.RUNNER_ENVIRONMENT === "github-hosted") {
  test("浏览器隔离", async () => {
    const { createServer } = await import("node:http");
    const { setTimeout: delay } = await import("node:timers/promises");
    const beats: Record<string, number> = {};
    const server = createServer((req, res) => {
      const path = req.url?.slice(1);
      if (!path || !/^(?:beat-)?(?:main|start|edge|existing)$/.test(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (path.startsWith("beat-")) {
        beats[path.slice(5)] = Date.now();
        res.writeHead(204);
        res.end();
        return;
      }
      console.log("OC-local-browser", path);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        `<title>OliverCode-${path === "edge" ? "Edge" : "URL"}-Probe-71c9</title><script>setInterval(()=>fetch('/beat-${path}',{cache:'no-store'}),200)</script>Test window`,
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("test address");
      const base = `http://127.0.0.1:${address.port}`;
      const app = await launch();
      await button("开始").click();
      await button("选择文件夹").click();
      await button("其他文件夹").click();
      await button("信任").click();
      const id = "url-check";
      const profile = join(tmpdir(), "OliverCode-Edge-external-71c9");
      const edge = join(
        process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
        "Microsoft/Edge/Application/msedge.exe",
      );
      const folder = join(root, "OliverCode-Folder-Probe-71c9");
      await mkdir(folder);
      const probe = resolve(import.meta.dirname, "../../../packages/launcher/dist/x64/console.exe");
      await page.evaluate(
        async ({ id, project }) =>
          window.olivercode.terminal.create({
            terminalId: id,
            projectDir: project,
            cols: 150,
            rows: 30,
          }),
        { id, project },
      );
      const send = async (command: string) =>
        page.evaluate(
          async ({ terminalId, data }) => window.olivercode.terminal.input({ terminalId, data }),
          { terminalId: id, data: `${command}\r` },
        );
      await send(`start '${base}/start'`);
      await delay(2000);
      await send(`start '${folder}'`);
      if (existsSync(edge))
        await send(
          `& '${edge}' '--user-data-dir=${profile}' --no-first-run --no-default-browser-check '${base}/edge'`,
        );
      await delay(3500);
      await page.evaluate((url) => window.olivercode.shell.openUrl({ url }), `${base}/main`);
      await delay(1900);
      await send(`& '${probe}' windows`);
      await delay(800);
      const snapshot = await page.evaluate(
        (terminalId) => window.olivercode.terminal.replay({ terminalId }),
        id,
      );
      console.log(
        "OC-membership",
        JSON.stringify(
          (await import("node:util"))
            .stripVTControlCharacters(snapshot.data)
            .match(/OC-(visible|windows-sample)[a-zA-Z=0-9 -]+/g),
        ),
      );
      console.log("OC-browser-before", JSON.stringify(Object.keys(beats)));
      await page.evaluate((terminalId) => window.olivercode.terminal.close({ terminalId }), id);
      const cutoff = Date.now() + 250;
      await delay(3200);
      console.log(
        "OC-browser-after",
        JSON.stringify(Object.keys(beats).filter((name) => (beats[name] ?? 0) > cutoff)),
      );
      await quit(app);
    } finally {
      server.closeAllConnections();
      server.close();
      const { spawnSync } = await import("node:child_process");
      const probe = resolve(import.meta.dirname, "../../../packages/launcher/dist/x64/console.exe");
      const result = spawnSync(probe, ["close"], { encoding: "utf8" });
      console.log(
        "OC-local-windows",
        JSON.stringify(result.stdout.split("\n").filter((l) => l.includes("OC-visible"))),
      );
    }
  });
}
