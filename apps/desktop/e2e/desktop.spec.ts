import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  type AppClient,
  AppSettings,
  type NativeEnginePort,
  Response,
  ScheduleDraft,
} from "@olivercode/contracts";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { processState } from "../../../packages/engine/test/process-state.ts";
import { dial } from "../../host/src/channel.ts";
import { childEnvironment, devDirectory } from "../src/config.ts";
import type { TaskWindows } from "../src/windows/protocol.ts";
import { channel } from "../src/wire.ts";
import { checkBoundaries, checkDrop } from "./boundaries.ts";
import {
  assist,
  editPage,
  identities,
  localSite,
  measure,
  restored,
  scaled,
  sideBySide,
  socketFixture,
} from "./browser.ts";
import { type Fixture, fixture, readLog } from "./fixture.ts";

declare global {
  interface Window {
    olivercode: AppClient;
    taskWindows?: TaskWindows;
  }
}

const dir = resolve(import.meta.dirname, "..");
let app: ElectronApplication | undefined;
let profile: string;
let data: string;
let project: string;
let page: Page;
const errors: string[] = [];
const button = (name: string) => page.getByRole("button", { name, exact: true });
const navigation = (name: string) =>
  page.getByRole("banner").getByRole("button", { name, exact: true });
const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
const approval = () => page.getByRole("button", { name: /^仅这一次/ });
const output = () => join(project, "模拟结果.txt");
const saved = async () =>
  AppSettings.parse(JSON.parse(await readFile(join(data, "settings.json"), "utf8")));
const shot = async (name: string) => {
  const folder = process.env.OLIVERCODE_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
};
const trace = () => readFile(join(data, "simulation", "trace"), "utf8");
async function checkStopped() {
  const pids = Array.from((await trace()).matchAll(/^start (\d+)$/gm), (m) => Number(m[1]));
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) await expect.poll(() => processState(pid)).not.toBe("running");
}

test.beforeEach(async () => {
  errors.length = 0;
  profile = randomUUID();
  data = devDirectory(dir, profile);
  project = await realpath(await mkdtemp(join(tmpdir(), "oc-project-")));
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ notify: { system: false, inApp: false } }),
  );
});
async function boot(kind?: Fixture, scale?: number, folder?: string) {
  app = await _electron.launch({
    args: [
      kind ? await fixture(dir, data, kind) : join(dir, "dist"),
      `--user-data-dir=${data}`,
      ...(scale ? [`--force-device-scale-factor=${scale}`] : []),
      ...(folder ? [`--olivercode-folder=${folder}`] : []),
      "--use-mock-keychain",
      "--password-store=basic",
    ],
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
  });
  const desktop = app;
  await desktop.evaluate(({ app, dialog }, path) => {
    // Stub native OS panels only. All product dialogs are real React sheets.
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      Reflect.set(
        globalThis,
        "promptMessage",
        (options ?? (_win as Electron.MessageBoxOptions)).message,
      );
      return { response: 0, checkboxChecked: false };
    };
    dialog.showMessageBoxSync = () => 0;
    // Let Playwright detach its inspector after the app's own shutdown sequence.
    app.once("will-quit", (event) => {
      event.preventDefault();
      Reflect.set(globalThis, "readyToQuit", true);
    });
  }, project);
  return desktop;
}
async function launch(kind?: Fixture, scale?: number, folder?: string) {
  const desktop = await boot(kind, scale, folder);
  page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await expect(page.locator(".win")).toBeVisible();
  return desktop;
}
async function start() {
  await expect(button("开始")).toBeEnabled();
  await button("开始").click();
  await expect(button("选择文件夹")).toBeVisible();
}
async function create() {
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await page.getByRole("textbox").fill("请整理活动介绍");
  await button("发送").click();
  await expect(approval()).toBeVisible();
  expect(existsSync(output())).toBe(false);
}
async function completed() {
  await expect(page.getByRole("region", { name: "对话记录" })).toContainText("写好了。");
  await expect(button("看改动").first()).toBeVisible();
  expect(await readFile(output(), "utf8")).toBe("模拟任务已完成。\r\n");
}
async function approve() {
  await approval().click();
  await completed();
}
async function requestQuit(desktop: ElectronApplication) {
  await desktop.evaluate(({ app }) => app.quit());
}
async function quitFromTray(desktop: ElectronApplication) {
  await desktop.evaluate(() => {
    const tray = Reflect.get(globalThis, "testTray") as Electron.Menu;
    const quit = tray.items.find((item) => item.label === "退出");
    if (!quit) throw new Error("missing_quit");
    quit.click();
  });
}
async function finish(desktop: ElectronApplication) {
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "readyToQuit")))
    .toBe(true);
  await desktop.close();
  app = undefined;
}
async function powerOff(desktop: ElectronApplication, reason: "power" | "session" = "power") {
  return desktop.evaluate(({ BrowserWindow, powerMonitor }, kind) => {
    let delayed = false;
    const event = {
      preventDefault() {
        delayed = true;
      },
    };
    if (kind === "power") powerMonitor.emit("shutdown", event);
    else BrowserWindow.getAllWindows()[0]?.emit("query-session-end", event);
    return delayed;
  }, reason);
}
test.afterEach(async () => {
  const info = test.info();
  if (app) {
    if (info.status !== info.expectedStatus && page && !page.isClosed())
      console.log(
        (
          await page
            .locator("body")
            .ariaSnapshot({ timeout: 1000 })
            .catch(() => "")
        ).slice(-2300),
      );
    // A failed test may have left an approval or unsaved editor on screen.
    // Exercise shutdown, which supersedes both, before disconnecting.
    if (!(await app.evaluate(() => Reflect.get(globalThis, "readyToQuit")))) await powerOff(app);
    await finish(app);
  }
  await Promise.all(
    [data, project].map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })),
  );
  expect(errors).toEqual([]);
});

async function command(...args: string[]) {
  const electron = createRequire(import.meta.url)("electron") as string;
  const cli = spawn(electron, [join(dir, "dist", "cli.mjs"), ...args], {
    cwd: project,
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile, ELECTRON_RUN_AS_NODE: "1" },
  });
  let stdout = "",
    stderr = "";
  cli.stdout.setEncoding("utf8").on("data", (v) => {
    stdout += v;
  });
  cli.stderr.setEncoding("utf8").on("data", (v) => {
    stderr += v;
  });
  cli.stdin.end();
  const [code] = await once(cli, "close");
  return { code, stdout, stderr };
}

test("外部 AI 专用配置可直接启动标准流，首次同意、任务等人、撤销由桌面决定", async () => {
  const desktop = await launch();
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await expect(page.getByRole("textbox")).toBeVisible();
  const invite = await page.evaluate(() =>
    window.olivercode.outside.invite({ name: "本机编辑器" }),
  );
  const { command, args, env } = JSON.parse(invite.config).mcpServers.olivercode;
  const child = spawn(command, args, { cwd: project, env: { ...childEnvironment(data), ...env } });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  async function rpc(method: string, params: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++sequence, method, params })}\n`);
    const line = await lines.next();
    if (line.done) throw Error("stdio ended before reply");
    const reply = JSON.parse(line.value);
    expect(reply.id).toBe(sequence);
    return reply;
  }
  const call = async (name: string, input: object) => rpc("tools/call", { name, arguments: input });
  try {
    const init = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      clientInfo: { name: "fixture" },
    });
    expect(init.result?.serverInfo.name).toBe("olivercode");
    await page.getByText("能操作任务", { exact: true }).click();
    await button("允许连接").click();
    expect((await rpc("tools/list", {})).result.tools).toHaveLength(7);
    const requestId = randomUUID();
    const start = await call("start_task", { text: "整理本周的介绍", requestId });
    const taskId = start.result?.structuredContent.taskId;
    expect(typeof taskId).toBe("string");
    const waiting = await call("wait_task", { taskId });
    expect(waiting.result.structuredContent.needsUser).toBe(true);
    expect((await call("approve", { taskId })).error).toBeTruthy();
    await page
      .getByRole("button", { name: /整理本周的介绍/ })
      .first()
      .click();
    await approve();
    expect((await call("get_result", { requestId })).result.structuredContent.success).toBe(true);
    await page.evaluate((id) => window.olivercode.outside.revoke({ id }), invite.id);
    expect((await call("list_tasks", {})).error).toBeTruthy();
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  }
  await requestQuit(desktop);
  await finish(desktop);
});

test("外接小应用隔离载入一次性文档，只用消息通道联络宿主", async () => {
  const desktop = await launch("widget");
  const url = await desktop.evaluate(() =>
    Reflect.get(
      globalThis,
      "testDocument",
    )(`<p>河畔咖啡</p>
   <script>parent.postMessage({kind:"ready",node:typeof require,api:typeof window.olivercode},"*")</script>`),
  );
  await page.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    window.addEventListener("message", (event) => {
      if (event.source === frame.contentWindow && event.data?.kind === "ready")
        document.title = JSON.stringify([event.origin, event.data.node, event.data.api]);
    });
    frame.src = src;
    document.body.append(frame);
  }, url);
  await expect(page).toHaveTitle(JSON.stringify(["null", "undefined", "undefined"]));
  await expect(page.frameLocator("iframe").getByText("河畔咖啡")).toBeVisible();
  await requestQuit(desktop);
  await finish(desktop);
});

test("终端发起任务，桌面审批后命令行只输出回答", async () => {
  const desktop = await launch();
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await expect(page.getByRole("textbox")).toBeVisible();
  const result = await command("run", "跑一遍测试，把失败的修了", "--wait", "--json");
  expect(result.code, result.stderr).toBe(2);
  expect(result.stderr).toContain("桌面");
  const { taskId, state } = JSON.parse(result.stdout);
  expect(state).toBe("awaiting_approval");
  expect(existsSync(output())).toBe(false);
  await page
    .getByRole("button", { name: /跑一遍测试/ })
    .first()
    .click();
  await expect(approval()).toBeVisible();
  await shot("命令行任务等待桌面审批");
  await approve();
  const done = await command("wait", taskId);
  expect(done.code, done.stderr).toBe(0);
  expect(done.stdout).toBe("写好了。\n");
  expect(done.stderr).toContain("已完成");
  const check = await command("db", "check", "--json");
  expect(check.code, check.stderr).toBe(0);
  expect(JSON.parse(check.stdout).problems).toEqual([]);
  const repair = await command("db", "repair", "--json");
  expect(repair.code, repair.stderr).toBe(2);
  expect(JSON.parse(repair.stdout).plan.kind).toBe("repair");
  expect(JSON.parse((await command("backup", "list", "--json")).stdout)).toEqual([]);
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
});

test("无窗口后台在桌面退出后执行定时任务，重开接上同一条审批", async () => {
  test.setTimeout(60_000);
  const service = await _electron.launch({
    args: [
      join(dir, "dist"),
      `--user-data-dir=${join(data, "service-session")}`,
      "--olivercode-background",
      "--use-mock-keychain",
      "--password-store=basic",
    ],
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
  });
  try {
    await expect
      .poll(
        async () => {
          const link = await dial(data).catch(() => undefined);
          link?.close();
          return link?.background;
        },
        { timeout: 15000 },
      )
      .toBe(true);
    expect(
      await service.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(0);
    const desktop = await launch();
    expect((await page.evaluate(() => window.olivercode.local.status({}))).running).toBe(true);
    await create();
    await approve();
    await writeFile(output(), "等待核对");
    const schedule = ScheduleDraft.parse({
      projectDir: project,
      agentId: "test",
      permission: "ask",
      work: { kind: "text", text: "后台核对" },
      cadence: { kind: "once", at: Date.now() + 3200 },
    });
    const { scheduleId } = await page.evaluate(
      (schedule) => window.olivercode.schedules.save({ schedule }),
      schedule,
    );
    await requestQuit(desktop);
    await finish(desktop);
    const link = await dial(data);
    let id: string | undefined;
    try {
      expect(link.background).toBe(true);
      expect(link.realAI).toBe(false);
      await expect
        .poll(
          async () => {
            const reply = Response.parse(
              await link.call({
                service: "engine",
                method: "request",
                input: { type: "tasks" },
              }),
            );
            if (reply.type !== "tasks") throw Error();
            const task = reply.tasks.find((t) => t.scheduleId === scheduleId);
            id = task?.taskId;
            return task?.state;
          },
          { timeout: 14000 },
        )
        .toBe("awaiting_approval");
    } finally {
      link.close();
    }
    expect(service.windows()).toHaveLength(0);
    expect(await readFile(output(), "utf8")).toBe("等待核对");
    const back = await launch();
    const tasks = await page.evaluate(() => window.olivercode.engine.request({ type: "tasks" }));
    expect(
      tasks.type === "tasks" &&
        tasks.tasks.some((t) => t.taskId === id && t.state === "awaiting_approval"),
    ).toBe(true);
    await page
      .getByRole("button", { name: /后台核对/ })
      .first()
      .click();
    await expect(approval()).toBeVisible();
    await shot("后台定时任务等待审批");
    await approve();
    const { code, stdout, stderr } = await command("wait", String(id), "--json");
    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ taskId: id, state: "completed", text: "写好了。" });
    expect(stderr).toContain("已完成");
    await requestQuit(back);
    await finish(back);
  } finally {
    await service.close();
  }
  await checkStopped();
});

test("选文件夹、信任、发送、等同意、看改动、撤回、恢复和重开", async () => {
  const desktop = await launch();
  expect(await desktop.evaluate(({ app }) => app.getPath("userData"))).toBe(data);
  await create();
  await approve();
  await shot("任务做完");
  await button("看改动").first().click();
  const panel = page.getByRole("complementary", { name: "改动" });
  await expect(panel).toContainText("模拟任务已完成。");
  await panel.getByRole("button", { name: "撤回", exact: true }).click();
  await button("撤回 1 个文件").click();
  await expect.poll(() => existsSync(output())).toBe(false);
  await panel.getByRole("button", { name: "恢复", exact: true }).click();
  await dialog("恢复上次撤回的改动？").getByRole("button", { name: "恢复" }).click();
  await expect.poll(() => existsSync(output())).toBe(true);
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
  await launch();
  await page
    .getByRole("button", { name: /请整理活动介绍/ })
    .first()
    .click();
  await completed();
});

test("真实工具的填空和模板进项目，准备副本用完就回收", async () => {
  const seeds = join(data, "tools/.oc-tools/seeds");
  await mkdir(join(seeds, randomUUID(), "上次没有提交的模板"), { recursive: true });
  await launch("engine");
  expect(await readdir(seeds)).toEqual([]);
  await start();
  await shot("开始页");
  await navigation("工具箱").click();
  await button("整理发票").first().click();
  await page.getByRole("textbox", { name: "月份" }).fill("12 月");
  await shot("工具箱");
  await button("选择文件夹").click();
  await button("选其他文件夹").click();
  await button("开始做").click();
  await button("信任并开始做").click();
  await expect(approval()).toBeVisible();
  await expect(page.getByRole("region", { name: "对话记录" })).toContainText("12 月");
  await approve();
  for (const name of ["汇总模板.xlsx", "分类规则.md"]) {
    expect(await readFile(join(project, "整理发票", name))).toEqual(
      await readFile(join(dir, "dist/tools/t1", name)),
    );
  }
  await expect.poll(() => readdir(seeds)).toEqual([]);
});

test("终端可输入，关窗留托盘，重开还是原进程，退出后清理", async () => {
  const desktop = await launch("engine");
  await create();
  await approve();
  await button("新开一个终端").first().click();
  await page.locator(".xterm-screen").click();
  // Exercise early input and repaint without a cold PowerShell module search.
  const command =
    process.platform === "win32"
      ? '[Console]::Clear(); [Console]::WriteLine("OliverCode $(6 * 7) PID=$PID")'
      : 'PS1="$ "; printf "\\033[2J\\033[H"; echo "OliverCode $((6 * 7)) PID=$$"';
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
  const rows = page.locator(".xterm-rows");
  await expect(rows).toContainText(/OliverCode 42 PID=\d+/);
  const pid = Number((await rows.textContent())?.match(/PID=(\d+)/)?.[1]);
  expect(pid).toBeGreaterThan(1);
  await shot("终端");
  await closeWindow(desktop);
  await reopenWindow(desktop);
  await expect(rows).toContainText(`OliverCode 42 PID=${pid}`);
  await page.locator(".xterm-screen").click();
  await page.keyboard.type(
    process.platform === "win32" ? '[Console]::WriteLine("reopen $PID")' : 'echo "reopen $$"',
  );
  await page.keyboard.press("Enter");
  await expect(rows).toContainText(`reopen ${pid}`);
  await requestQuit(desktop);
  await finish(desktop);
  await expect.poll(() => processState(pid)).not.toBe("running");
  await checkStopped();
});

test("文件页保存文本，外部改动触发冲突而不覆盖磁盘", async () => {
  const file = join(project, "项目介绍.txt");
  await writeFile(file, "原文\r\n");
  await launch("engine");
  await create();
  await approve();
  await button("文件").last().click();
  await button("项目介绍.txt").click();
  await button("直接改").click();
  const editor = page.getByRole("textbox", { name: "文件内容" });
  await editor.fill("保存新内容");
  await button("改好了").click();
  await expect.poll(() => readFile(file, "utf8")).toBe("保存新内容");
  await button("直接改").click();
  await expect(editor).toHaveValue("保存新内容");
  await writeFile(file, "外部编辑");
  await editor.fill("我的草稿");
  // Autosave can raise the conflict sheet before a click reaches the editor.
  // Check both versions, then verify that manual save still refuses the stale edit.
  const conflict = dialog("文件在别处改过了");
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText("我的草稿");
  await expect(conflict).toContainText("外部编辑");
  await conflict.getByRole("button", { name: "稍后处理" }).click();
  await expect(conflict).toBeHidden();
  await button("改好了").click();
  await expect(editor).toHaveValue("我的草稿");
  await button("对比两版").click();
  await expect(conflict).toBeVisible();
  await expect(page.getByText("文件在别处改过了", { exact: true }).first()).toBeVisible();
  expect(await readFile(file, "utf8")).toBe("外部编辑");
});

// The column picker only exists in the wide layout. Use the desktop's default
// content size even when the CI display is narrower, including after relaunch.
async function openWideBoard() {
  await page.setViewportSize({ width: 1440, height: 900 });
  await navigation("指挥台").click();
}
async function showSidebar() {
  if (await button("展开侧栏").isVisible()) await button("展开侧栏").click();
}
test("设置按用途显示小活次数，单独修改一项后重开保留", async () => {
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({
      welcomed: true,
      textModels: { speech: { mode: "model", agentId: "test", modelId: "default" } },
    }),
  );
  const desktop = await launch();
  const response = await page.evaluate(() =>
    (window.olivercode.engine as NativeEnginePort).request({
      type: "generate_text",
      purpose: "speech",
      requestId: "speech-1",
      input: "这是一句口述",
    }),
  );
  expect(response).toMatchObject({ type: "generate_text", source: "model" });
  const open = async () => {
    await button("设置").first().click();
    await page.locator(".settings-side").getByRole("button", { name: "任务", exact: true }).click();
  };
  await open();
  const speech = () => page.getByRole("spinbutton", { name: "口述整理每日上限" });
  await expect(page.getByText("今天已用 0 次", { exact: true })).toHaveCount(5);
  await expect(page.getByText("今天已用 1 次", { exact: true })).toBeVisible();
  await expect(speech()).toHaveValue("200");
  await speech().fill("17");
  await speech().press("Enter");
  await expect.poll(async () => (await saved()).textLimits.speech).toBe(17);
  await requestQuit(desktop);
  await finish(desktop);
  await launch();
  await open();
  await expect(speech()).toHaveValue("17");
  await expect(page.getByRole("spinbutton", { name: "猜下一句每日上限" })).toHaveValue("100");
  await expect(page.getByRole("spinbutton", { name: "提交说明每日上限" })).toHaveValue("50");
});

test("设置即时生效，清理只删过期副本，重开保留主题、天数和指挥台列数", async () => {
  // Web previews made by the AI have a retention choice of their own.
  const week = () =>
    page
      .getByRole("group", { name: "保留多久", exact: true })
      .getByRole("button", { name: "7 天", exact: true });
  const desktop = await launch();
  await create();
  await approve();
  await openWideBoard();
  await button("三列").click();
  await expect(button("三列")).toHaveAttribute("aria-pressed", "true");
  await shot("指挥台");
  await navigation("任务").click();
  await button("设置").first().click();
  await button("外观").click();
  await button("深色").click();
  await expect(page.locator(".win")).toHaveAttribute("data-theme", "dark");
  await button("备份和撤回").click();
  await week().click();
  await button("缩短保留时间").click();
  await expect(week()).toHaveAttribute("aria-pressed", "true");
  // Two unreferenced manifests, both newer than the previous 30-day limit.
  const snapshots = join(data, "engine/snapshots");
  const source = (await readdir(snapshots, { recursive: true })).find((file) =>
    /[\da-f-]{36}\.json$/.test(file),
  );
  if (!source) throw new Error("missing_snapshot");
  const manifest = join(snapshots, source);
  async function orphan(days: number) {
    const file = join(dirname(manifest), `${randomUUID()}.json`);
    await copyFile(manifest, file);
    const time = new Date(Date.now() - days * 86400000);
    await utimes(file, time, time);
    return file;
  }
  const old = await orphan(10),
    recent = await orphan(2);
  await button("清理").click();
  await button("清理备份").click();
  await expect.poll(() => existsSync(old)).toBe(false);
  expect(existsSync(recent)).toBe(true);
  await requestQuit(desktop);
  await finish(desktop);
  expect(await saved()).toMatchObject({ theme: "dark", keepBackupsDays: 7, board: { columns: 3 } });
  await launch();
  await expect(page.locator(".win")).toHaveAttribute("data-theme", "dark");
  await openWideBoard();
  await expect(button("三列")).toHaveAttribute("aria-pressed", "true");
  await navigation("任务").click();
  await button("设置").first().click();
  await button("备份和撤回").click();
  await expect(week()).toHaveAttribute("aria-pressed", "true");
});
async function closeWindow(desktop: ElectronApplication) {
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect
    .poll(() =>
      desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(false);
}

async function reopenWindow(desktop: ElectronApplication) {
  await desktop.evaluate(() => {
    const tray = Reflect.get(globalThis, "testTray") as Electron.Menu;
    const open = tray.items.find((item) => item.label === "打开窗口");
    if (!open) throw new Error("missing_tray_action");
    open.click();
  });
  await expect
    .poll(() =>
      desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(true);
}

test("关窗后任务继续，从托盘打开看结果，不重复运行", async () => {
  const desktop = await launch("engine");
  await desktop.evaluate(({ powerSaveBlocker }) => {
    const start = powerSaveBlocker.start.bind(powerSaveBlocker);
    powerSaveBlocker.start = (type) => {
      const id = start(type);
      Reflect.set(globalThis, "blockerId", id);
      return id;
    };
  });
  await create();
  const blocker = () =>
    desktop.evaluate(({ powerSaveBlocker }) => {
      const id = Reflect.get(globalThis, "blockerId");
      return [id, powerSaveBlocker.isStarted(id)];
    });
  const before = await blocker();
  expect(before).toEqual([expect.any(Number), false]);
  await closeWindow(desktop);
  await requestQuit(desktop);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "promptMessage")))
    .toBe("退出 OliverCode？");
  await reopenWindow(desktop);
  await approval().click();
  await closeWindow(desktop);
  await expect.poll(() => existsSync(output())).toBe(true);
  await expect.poll(blocker).toEqual([expect.any(Number), false]);
  expect((await blocker())[0]).not.toBe(before[0]);
  await reopenWindow(desktop);
  await completed();
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "starts"))).toBe(1);
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
});
test("Electron 就绪前收到退出，不创建窗口或启动引擎", async () => {
  // Playwright connects after Electron is ready. Request quit in the same
  // turn as the main module instead, in this test's private copy only.
  const temp = await fixture(dir, data, "engine");
  await appendFile(
    join(temp, "dist", "main.cjs"),
    '\n{ const {app} = require("electron"); if (app.isReady()) process.exit(2); app.quit(); }\n',
  );
  const child = spawn(
    createRequire(import.meta.url)("electron"),
    [temp, `--user-data-dir=${data}`, "--use-mock-keychain", "--password-store=basic"],
    {
      env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  try {
    await expect.poll(() => child.exitCode).toBe(0);
    expect(await readLog(data)).toMatch(/ start\n[^\n]+ quit_requested\n[^\n]+ stop\n$/);
    expect(existsSync(join(data, "window.json"))).toBe(false);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
});

for (const phase of [
  "window",
  "spawn",
  "assembly",
  "database",
  "document",
  "settings",
  "snapshot",
] as const) {
  test(`启动阶段退出不依赖页面，保存并结束已创建的引擎 ${phase}`, async () => {
    if (phase === "snapshot")
      await writeFile(join(data, "settings.json"), JSON.stringify({ keepInTray: false }));
    const desktop = phase === "snapshot" ? await launch(phase) : await boot(phase);
    await expect
      .poll(() =>
        phase === "assembly" || phase === "database"
          ? existsSync(join(data, "assembling"))
          : desktop.evaluate(() => Reflect.get(globalThis, "delayed")),
      )
      .toBe(true);
    const pid = await desktop.evaluate(() => Reflect.get(globalThis, "testEngine")?.pid);
    if (phase !== "window") expect(pid).toBeGreaterThan(0);
    if (phase === "settings") {
      // A close after the first show hides to tray by default, even if React
      // isn't mounted. The explicit tray action must still exit.
      await expect
        .poll(() =>
          desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
        )
        .toBe(true);
      await closeWindow(desktop);
      await quitFromTray(desktop);
    } else if (phase === "document" || phase === "snapshot") {
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    } else if (phase === "assembly") {
      expect(await powerOff(desktop, "session")).toBe(true);
    } else if (phase === "database") {
      expect(existsSync(join(data, "engine", "engine.sqlite"))).toBe(true);
      await requestQuit(desktop);
    } else {
      await requestQuit(desktop);
      if (phase === "spawn")
        await desktop.evaluate(
          () =>
            new Promise<void>((resolve) =>
              setImmediate(() => {
                Reflect.get(globalThis, "resume")();
                resolve();
              }),
            ),
        );
    }
    await finish(desktop);
    if (pid) await expect.poll(() => processState(pid)).not.toBe("running");
    const log = await readLog(data);
    expect(log).not.toContain("_failed");
    expect(log.match(/ stop\n/g)).toHaveLength(1);
    if (phase === "window") expect(log).not.toContain("engine_");
    else expect(log).toMatch(/ engine_exit 0\n[^\n]+ stop\n/);
    if (phase === "settings") expect(log).toContain(" window_hidden");
    else expect(log).not.toContain(" window_hidden");
    if (phase !== "settings" && phase !== "snapshot") expect(log).not.toContain(" window_open");
    if (phase === "spawn" || phase === "assembly") {
      expect(existsSync(join(data, "simulation"))).toBe(false);
      expect(existsSync(join(data, "engine"))).toBe(false);
    }
  });
}

test("欢迎页没有任务时快捷键直接退出", async () => {
  await writeFile(join(data, "settings.json"), JSON.stringify({ quitShortcut: "once" }));
  const desktop = await launch();
  await expect(button("开始")).toBeEnabled();
  // CDP keyboard events go to the page directly. Use the native input path
  // so Electron can intercept the chord before the page sees it.
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.focus();
    win?.webContents.sendInputEvent({
      type: "keyDown",
      keyCode: "Q",
      modifiers: [process.platform === "darwin" ? "meta" : "control"],
    });
  });
  await finish(desktop);
  expect(await readLog(data)).toContain(" engine_exit 0");
});

test("欢迎页完全停止回应时，空闲退出不等待页面", async () => {
  const desktop = await launch();
  await expect(button("开始")).toBeEnabled();
  const session = await page.context().newCDPSession(page);
  await session.send("Debugger.enable");
  const paused = new Promise<void>((resolve) => session.once("Debugger.paused", () => resolve()));
  void session.send("Runtime.evaluate", { expression: "debugger;" }).catch(() => {});
  await paused;
  try {
    await requestQuit(desktop);
    await finish(desktop);
  } finally {
    if (app && !page.isClosed()) await session.send("Debugger.resume").catch(() => {});
  }
  expect(await readLog(data)).toContain(" engine_exit 0");
});

test("保存完成后不再等待页面的卸载回调", async () => {
  const desktop = await launch("unload");
  await expect(button("开始")).toBeEnabled();
  await desktop.evaluate(({ ipcMain }) => {
    // If Chromium gets a chance to wait on the renderer again, record the
    // regression and release the synchronous call so the fixture can exit.
    ipcMain.once("test:unload", (event) => {
      Reflect.set(globalThis, "unloading", true);
      event.returnValue = true;
    });
  });
  await requestQuit(desktop);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "readyToQuit")))
    .toBe(true);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "unloading"))).toBeUndefined();
  await finish(desktop);
  expect(await readLog(data)).toMatch(/ engine_exit 0\n[^\n]+ stop\n/);
});

test("欢迎页有任务时可取消、再次确认并停止任务", async () => {
  const desktop = await launch();
  await expect(button("开始")).toBeEnabled();
  await page.evaluate(async () => {
    const { shell, engine } = window.olivercode;
    const { path: projectDir } = await shell.pickFolder({});
    if (!projectDir) throw new Error("missing_test_project");
    await engine.request({ type: "trust", commandId: "trust", projectDir });
    await engine.request({
      type: "create",
      commandId: "create",
      projectDir,
      agentId: "test",
      taskId: "welcome",
      text: "准备资料",
    });
  });
  await expect.poll(() => existsSync(join(data, "simulation", "trace"))).toBe(true);
  await expect.poll(trace).toContain("prompt");
  await expect(button("开始")).toBeEnabled();
  await requestQuit(desktop);
  await expect(quitDialog()).toHaveCount(1);
  await button("取消").click();
  await expect(button("开始")).toBeEnabled();
  await requestQuit(desktop);
  await button("退出").click();
  await finish(desktop);
  await checkStopped();
});
const quitDialog = () => dialog("退出 OliverCode？");
const draftDialog = () => dialog("工具还没存好，确定离开吗？");
async function newDraft() {
  await navigation("工具箱").click();
  const categories = button("分类");
  await expect(categories.or(button("做一个工具"))).toBeVisible();
  if (await categories.isVisible()) await categories.click();
  await button("做一个工具").click();
  await page.getByRole("textbox", { name: "工具名字" }).fill("我的草稿");
}

// Delay just the cancellation report. React has already removed its sheet,
// while the host still owns the previous snapshot. No sleep or timing guesses.
async function holdCancellation(desktop: ElectronApplication) {
  await page.evaluate(() => window.olivercode.settings.get({}));
  await desktop.evaluate(({ ipcMain }, key) => {
    const [report] = ipcMain.listeners(key) as ((
      event: Electron.IpcMainEvent,
      ...args: unknown[]
    ) => void)[];
    if (!report) throw new Error("missing_layer_listener");
    ipcMain.off(key, report);
    ipcMain.once(key, (event, ...args) => {
      ipcMain.on(key, report);
      Reflect.set(globalThis, "releaseLayer", () => report(event, ...args));
    });
  }, channel.layer);
  await button("继续改").click();
  await expect(draftDialog()).toHaveCount(0);
  await expect
    .poll(() => desktop.evaluate(() => typeof Reflect.get(globalThis, "releaseLayer")))
    .toBe("function");
}

for (const order of ["迟到的隐藏", "迟到的取消", "取消和隐藏都迟到"] as const) {
  test(`草稿退出请求保留到确认框出现，${order}`, async () => {
    const desktop = await launch("engine");
    await start();
    await newDraft();
    await closeWindow(desktop);
    const held = order !== "迟到的隐藏";
    if (held) {
      await quitFromTray(desktop);
      await expect(draftDialog()).toHaveCount(1);
      await holdCancellation(desktop);
    }
    if (order !== "迟到的取消") {
      await desktop.evaluate(({ BrowserWindow, ipcMain }, key) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error("missing_window");
        ipcMain.prependOnceListener(key, () => {
          if (!win.isVisible()) throw new Error("window_not_restored");
          win.emit("hide");
          Reflect.set(globalThis, "lateHide", true);
        });
      }, channel.quit);
    }
    await quitFromTray(desktop);
    await expect(draftDialog()).toHaveCount(1);
    if (order !== "迟到的取消")
      expect(await desktop.evaluate(() => Reflect.get(globalThis, "lateHide"))).toBe(true);
    if (held) {
      await page.evaluate(() => window.olivercode.settings.get({}));
      await desktop.evaluate(() => Reflect.get(globalThis, "releaseLayer")());
    }
    expect(await desktop.evaluate(() => Reflect.get(globalThis, "promptMessage"))).toBeUndefined();
    await expect(page.getByRole("textbox", { name: "工具名字" })).toHaveValue("我的草稿");
    await button("放弃修改").click();
    await finish(desktop);
  });
}

for (const task of [false, true]) {
  test(`系统确认保留草稿，${task ? "同时说明未完成的任务" : "只说明草稿"}`, async () => {
    const desktop = await launch("engine");
    if (task) await create();
    else await start();
    await newDraft();
    await page.evaluate(() => window.olivercode.settings.get({}));
    await desktop.evaluate(({ BrowserWindow, dialog, ipcMain }, key) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error("missing_window");
      const prompts: Electron.MessageBoxOptions[] = [];
      Reflect.set(globalThis, "nativePrompts", prompts);
      dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
        prompts.push(options ?? (_win as Electron.MessageBoxOptions));
        return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false };
      };
      // Hand ownership to the OS just before the page's first reply is delivered.
      ipcMain.prependOnceListener(key, () => win.emit("unresponsive"));
    }, channel.quit);
    const prompts = () => desktop.evaluate(() => Reflect.get(globalThis, "nativePrompts"));
    await closeWindow(desktop);
    await quitFromTray(desktop);
    await expect.poll(prompts).toHaveLength(1);
    const expected = {
      message: "工具还没存好，确定退出吗？",
      detail: task
        ? "退出后，没保存的工具修改会丢失。\n\n有 1 个任务还没做完，退出后会停下，下次打开可以接着做。"
        : "退出后，没保存的工具修改会丢失。",
      buttons: ["继续改", "放弃修改并退出"],
      defaultId: 0,
      cancelId: 0,
    };
    expect(await prompts()).toMatchObject([expected]);
    await expect(page.getByRole("textbox", { name: "工具名字" })).toHaveValue("我的草稿");
    await expect(draftDialog().or(quitDialog())).toHaveCount(0);
    await requestQuit(desktop);
    await expect.poll(prompts).toMatchObject([expected, expected]);
    await finish(desktop);
    if (task) await checkStopped();
  });
}

for (const task of [true, false]) {
  test(
    task
      ? "未完成任务和工具草稿依次各问一次，确认后退出"
      : "只有草稿时不问任务，托盘退出也不能漏问",
    async () => {
      const desktop = await launch("engine");
      if (task) await create();
      else await start();
      await newDraft();
      if (!task) await closeWindow(desktop);
      for (const cancel of [true, false]) {
        await requestQuit(desktop);
        if (task) {
          await expect(quitDialog()).toHaveAttribute("data-oc-quit", "");
          await button("退出").click();
        }
        await expect(draftDialog()).toHaveAttribute("data-oc-quit", "");
        await expect(quitDialog()).toHaveCount(0);
        if (cancel) {
          await requestQuit(desktop);
          await expect(draftDialog()).toHaveCount(1);
          await button("继续改").click();
          await expect(page.getByRole("textbox", { name: "工具名字" })).toHaveValue("我的草稿");
        }
      }
      expect(
        await desktop.evaluate(() => Reflect.get(globalThis, "promptMessage")),
      ).toBeUndefined();
      await button("放弃修改").click();
      await finish(desktop);
    },
  );
}
test("关闭托盘后关窗可取消，确认一次后退出", async () => {
  const desktop = await launch();
  await create();
  await showSidebar();
  await button("设置").first().click();
  await button("通用").click();
  await page.getByRole("switch", { name: "关掉窗口后留在托盘" }).click();
  await expect.poll(async () => (await saved()).keepInTray).toBe(false);
  // The file is written before the main process hears about it. A reply arrives after that.
  await page.evaluate(() => window.olivercode.settings.get({}));
  const close = () =>
    desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await close();
  await expect(quitDialog()).toHaveCount(1);
  await close();
  await expect(quitDialog()).toHaveCount(1);
  await button("取消").click();
  await expect(quitDialog()).toHaveCount(0);
  await close();
  await expect(quitDialog()).toHaveCount(1);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "promptMessage"))).toBeUndefined();
  await button("退出").click();
  await finish(desktop);
  await checkStopped();
});

const historyButton = () => page.getByRole("button", { name: /^看以前几次/ });
const scheduleHistory = () => page.getByRole("region", { name: "看以前几次" });

async function scheduledOrder() {
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await showSidebar();
  await button("自动").click();
  await expect(page.getByText("还没有定时任务")).toBeVisible();
  // The picker has minute precision. Use the production IPC for a nearer time
  // without changing either the machine's clock or the packaged app.
  return page.evaluate(
    (projectDir) =>
      window.olivercode.schedules.save({
        schedule: {
          work: { kind: "text", text: "汇总昨天的订单" },
          projectDir,
          agentId: "test",
          cadence: { kind: "once", at: Date.now() + 1500 },
          quiet: true,
        },
      }),
    project,
  );
}

test("定时任务到点后等同意、在历史中看结果，重开不重复，删掉任务仍保留记录", async () => {
  const desktop = await launch();
  const { scheduleId } = await scheduledOrder();
  await expect(button("开机自动打开")).toBeVisible();
  await historyButton().click();
  await expect(scheduleHistory()).toContainText("等你同意");
  await expect(scheduleHistory()).toContainText("模拟结果.txt");
  await expect(button("开机自动打开")).toHaveCount(0);
  expect(existsSync(output())).toBe(false);
  await scheduleHistory().getByRole("button").click();
  await approve();
  await page.locator(".oc-task-head").getByRole("button", { name: "更多" }).click();
  await button("看定时任务").click();
  await expect(page.getByLabel("到时间要做什么")).toHaveValue("汇总昨天的订单");
  await page.keyboard.press("Escape");
  await historyButton().click();
  await expect(scheduleHistory()).toContainText("写好了。");
  await expect(page.getByRole("banner")).toBeInViewport({ ratio: 1 });
  await shot("定时任务历史");
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
  await launch();
  await showSidebar();
  await button("自动").click();
  await historyButton().click();
  await expect(scheduleHistory()).toContainText("写好了。");
  const { runs } = await page.evaluate(
    (scheduleId) => window.olivercode.schedules.runs({ scheduleId }),
    scheduleId,
  );
  expect(runs).toHaveLength(1);
  const run = runs[0];
  if (!run?.taskId || !run.entryId) throw new Error("missing_schedule_target");
  expect(run.manual).toBe(false);
  expect(run.dueAt).toBeLessThanOrEqual(run.startedAt ?? 0);
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  await page.evaluate(
    (taskId) =>
      window.olivercode.engine.request({ type: "delete", taskId, commandId: crypto.randomUUID() }),
    run.taskId,
  );
  await expect(scheduleHistory().getByRole("button")).toBeDisabled();
  await expect(scheduleHistory()).toContainText("写好了。");
});

test("定时任务等同意时引擎退出，恢复后保留中断记录且不再派发", async () => {
  const desktop = await launch("engine");
  await scheduledOrder();
  await historyButton().click();
  await expect(scheduleHistory()).toContainText("等你同意");
  expect(
    await desktop.evaluate(() =>
      (Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess).kill(),
    ),
  ).toBe(true);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "promptMessage")))
    .toBe("任务引擎已重新启动");
  await showSidebar();
  await expect(page.getByText("停在一半", { exact: true }).first()).toBeVisible();
  await expect(historyButton()).toHaveAccessibleName(/没做成/);
  await expect(historyButton()).toHaveAttribute("aria-expanded", "true");
  await expect(scheduleHistory()).toContainText("停在一半");
  await expect(scheduleHistory().getByRole("button")).toHaveCount(1);
  await checkStopped();
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  expect(existsSync(output())).toBe(false);
});

test("引擎被杀后页面自动显示中断，只有点继续才再运行", async () => {
  const desktop = await launch("engine");
  await create();
  expect(
    await desktop.evaluate(() =>
      (Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess).kill(),
    ),
  ).toBe(true);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "promptMessage")))
    .toBe("任务引擎已重新启动");
  await showSidebar();
  await expect(page.getByText("停在一半", { exact: true }).first()).toBeVisible();
  await expect(button("继续").first()).toBeVisible();
  await expect(approval()).toHaveCount(0);
  expect(existsSync(output())).toBe(false);
  await checkStopped();
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  await button("继续").first().click();
  await approve();
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(2);
});

for (const reason of ["normal", "power", "session"] as const) {
  test(`退出或模拟关机，保存进度并关闭转接器 ${reason}`, async () => {
    const desktop = await launch();
    await create();
    if (reason === "normal") {
      await requestQuit(desktop);
      await button("退出").click();
    } else expect(await powerOff(desktop, reason)).toBe(true);
    await finish(desktop);
    await checkStopped();
    await launch();
    await page
      .getByRole("button", { name: /请整理活动介绍/ })
      .first()
      .click();
    await expect(button("继续").first()).toBeVisible();
    expect(existsSync(output())).toBe(false);
    expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
  });
}

test("软件内提醒出现在共享提示条，点击只能定位到任务", async () => {
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ notify: { system: false, inApp: true } }),
  );
  const desktop = await launch();
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.isFocused = () => true;
  });
  await create();
  const toast = page.locator(".ly .toast");
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("写入「模拟结果.txt」");
  await toast.getByRole("button").click();
  await expect(approval()).toBeVisible();
  expect(existsSync(output())).toBe(false);
});
test("浏览器长期身份清除、隐私销毁、登录弹窗隔离与重启确认", async () => {
  await localSite(async (url, requests) => {
    const desktop = await launch();
    await start();
    await identities(desktop, page, url);
    await requestQuit(desktop);
    await finish(desktop);
    expect(JSON.parse(await readFile(join(data, "browser-demo.json"), "utf8"))).toEqual([
      { taskId: "history", url: `${url}article`, title: "本机测试" },
    ]);
    requests.length = 0;
    const restarted = await launch();
    await restored(restarted, page, url, requests);
  });
});
for (const scale of [1.25, 1.5])
  test(`浏览器高 DPI 真窗口 ${scale}，遮挡和移动`, async () => {
    const desktop = await launch(undefined, scale);
    await start();
    await localSite((url) => scaled(desktop, page, url, scale));
  });
test("浏览器模拟授权、表单接口、报错、跨站确认、重验和接手", async () => {
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ browserAccess: true, notify: { system: false, inApp: false } }),
  );
  const desktop = await launch("engine");
  await create();
  await approve();
  await button("文件").first().click();
  await button("预览").first().click();
  await localSite((url, requests) => assist(desktop, page, url, requests));
});
test("浏览器里两个任务各测各的网页，互不占用", async () => {
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ browserAccess: "local", notify: { system: false, inApp: false } }),
  );
  const desktop = await launch("engine");
  await create();
  await approve();
  await completed();
  await localSite((url) => sideBySide(desktop, page, url));
});
test("浏览器同站独立缩放、身份隔离、跨屏布局、限制与休眠", async () => {
  const desktop = await launch("engine");
  await start();
  await localSite((url) => measure(desktop, page, url));
});
test("浏览器点选、还原样式、打码撤销、无声回放和登录接手", async () => {
  const desktop = await launch();
  await create();
  await approve();
  await button("文件").first().click();
  await button("预览").first().click();
  await localSite((url) => editPage(desktop, page, url));
});
test("网页在独立会话中，没有桌面能力，弹窗遮挡时不可见", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/file") {
      res.writeHead(200, { "Content-Disposition": "attachment; filename=sample.txt" });
      res.end("sample");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html;charset=utf-8" });
    res.end(`<title>预览</title><h1>本地预览</h1><input name="draft"><a download href="/file">下载</a>
      <img id="pixel" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
      <script>
        const socket = new WebSocket("ws://" + location.host + "/socket");
        socket.onmessage = e => document.body.dataset.socket = e.data;
        const script = document.createElement("script");
        script.src = URL.createObjectURL(new Blob(["document.body.dataset.blob = 'ok'"], {type:"text/javascript"}));
        document.body.append(script);
      </script>`);
  });
  socketFixture(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing_address");
    const url = `http://127.0.0.1:${address.port}/`;
    const desktop = await launch();
    const visible = () =>
      desktop.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.contentView.children.at(-1)?.getVisible(),
      );
    await desktop.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => {
        Reflect.set(globalThis, "downloadAsked", true);
        return 0;
      };
    });
    await create();
    await approve();
    await button("文件").first().click();
    await button("预览").first().click();
    const input = page.getByRole("textbox", { name: "网页地址" });
    await input.fill(url);
    await input.press("Enter");
    await expect.poll(visible).toBe(true);
    await expect
      .poll(() =>
        desktop.evaluate(({ webContents }) =>
          webContents.getAllWebContents().some((wc) => wc.getTitle() === "预览" && !wc.isLoading()),
        ),
      )
      .toBe(true);
    const detail = await desktop.evaluate(async ({ webContents, session }, url) => {
      const wc = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
      if (!wc) throw new Error("no_preview");
      return {
        separate: wc.session !== session.defaultSession,
        page: await wc.executeJavaScript(`(async () => [
          typeof window.olivercode,typeof require,typeof process,
          (await navigator.permissions.query({name:"geolocation"})).state,
          window.open("about:blank") === null
        ])()`),
      };
    }, url);
    expect(detail).toEqual({
      separate: true,
      page: ["undefined", "undefined", "undefined", "denied", true],
    });
    await expect
      .poll(() =>
        desktop.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((wc) => wc.getURL() === url)
              ?.executeJavaScript(
                '[document.body.dataset.socket,document.body.dataset.blob,document.getElementById("pixel").naturalWidth]',
              ),
          url,
        ),
      )
      .toEqual(["ok", "ok", 1]);
    await button("截图发给它").click();
    const toast = page.getByRole("status").filter({ hasText: "截图放进对话了" });
    await expect(toast).toBeVisible();
    const rect = await toast.boundingBox();
    const bounds = await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.contentView.children.at(-1)?.getBounds(),
    );
    if (!rect || !bounds) throw new Error("missing_bounds");
    expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x);
    expect(await visible()).toBe(true);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await expect(dialog("搜索")).toBeVisible();
    await expect.poll(visible).toBe(false);
    await page.keyboard.press("Escape");
    await expect.poll(visible).toBe(true);
    await desktop.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((wc) => wc.getURL() === url)
          ?.executeJavaScript('document.querySelector("a").click()'),
      url,
    );
    await expect
      .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "downloadAsked")))
      .toBe(true);
    const draft = (script: string) =>
      desktop.evaluate(
        ({ webContents }, [url, script]) =>
          webContents
            .getAllWebContents()
            .find((w) => w.getURL() === url)
            ?.executeJavaScript(script ?? ""),
        [url, script],
      );
    await draft("document.querySelector('input').value='还没填完'");
    await button("文件").last().click();
    await expect.poll(visible).toBe(false);
    await page.waitForTimeout(10000);
    await button("预览").first().click();
    await expect.poll(visible).toBe(true);
    expect(await draft("document.querySelector('input').value")).toBe("还没填完");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("终端打开文件夹，冷启动和已有窗口都要由用户确认信任", async () => {
  const other = join(project, "小林的 项目");
  await mkdir(other);
  const desktop = await launch(undefined, undefined, other);
  await button("开始").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(other);
  await button("信任").click();
  await expect(button("小林的 项目")).toBeVisible();
  const child = spawn(
    await desktop.evaluate(() => process.execPath),
    [join(dir, "dist"), `--user-data-dir=${data}`, "--olivercode-folder=."],
    {
      cwd: project,
      env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  try {
    const [code] = await once(child, "exit");
    expect(code).toBe(0);
    await expect(dialog).toContainText(project);
    expect(
      await page.evaluate(async () => {
        const r = await window.olivercode.engine.request({ type: "projects" });
        return r.type === "projects"
          ? r.projects.filter((p) => p.trusted).map((p) => p.projectDir)
          : [];
      }),
    ).toEqual([other]);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
});
test("同一开发资料只打开一次，第二次启动唤回原窗口", async () => {
  const desktop = await launch();
  await closeWindow(desktop);
  // On Windows Playwright's launcher is cmd.exe. Start Electron itself again.
  const executable = await desktop.evaluate(() => process.execPath);
  const child = spawn(executable, [join(dir, "dist"), `--user-data-dir=${data}`], {
    env: { ...childEnvironment(data), OLIVERCODE_DEV_PROFILE: profile },
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    const [code] = await once(child, "exit");
    expect(code).toBe(0);
    await expect
      .poll(() =>
        desktop.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter((win) => win.isVisible()).length,
        ),
      )
      .toBe(1);
    await expect(button("开始")).toBeEnabled();
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
});

test("主界面允许同源模块 Worker，仍禁止内联脚本", async () => {
  await launch("ui");
  expect(
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker("/assets/probe.js", { type: "module" });
          worker.onmessage = (event) => {
            worker.terminate();
            resolve(event.data);
          };
          worker.onerror = (event) => reject(new Error(event.message || "worker_failed"));
          worker.postMessage(41);
        }),
    ),
  ).toEqual([42, "undefined"]);

  expect(
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          document.addEventListener(
            "securitypolicyviolation",
            (event) => resolve(event.effectiveDirective),
            { once: true },
          );
          const inline = document.createElement("script");
          inline.textContent = "document.body.dataset.injected = 'yes'";
          document.head.append(inline);
        }),
    ),
  ).toBe("script-src-elem");
  expect(await page.locator("body").getAttribute("data-injected")).toBeNull();
});

test("每秒 200 次页面更新时记录浮层观察开销", async () => {
  await launch("ui");
  const result = await page.evaluate(async () => {
    const container = document.createElement("section");
    for (let i = 0; i < 5000; i++) container.append(document.createElement("span"));
    document.body.append(container);
    const line = document.createElement("div");
    container.append(line);
    await Promise.resolve();
    function sample(): { calls: number; elapsed: number } {
      return JSON.parse(document.documentElement.dataset.observer ?? "{}");
    }
    const before = sample(),
      start = performance.now();
    for (let i = 1; i <= 200; i++) {
      await new Promise((done) => setTimeout(done, Math.max(0, start + i * 5 - performance.now())));
      line.textContent = String(i);
    }
    await Promise.resolve();
    const after = sample();
    return {
      wallMs: performance.now() - start,
      calls: after.calls - before.calls,
      observerMs: after.elapsed - before.elapsed,
    };
  });
  console.log("MutationObserver", result);
  expect(result.calls).toBeGreaterThanOrEqual(200);
  expect(result.observerMs).toBeLessThan(result.wallMs * 0.05);
});

test("只允许合同内的消息、已选文件和可信协议", async () => {
  const desktop = await launch();
  await checkBoundaries(desktop, page, project, data);
});
test("拖入的磁盘文件可以检查，普通文本路径和空 File 不行", async () => {
  await launch();
  await checkDrop(page, project);
});
for (const engine of [true, false]) {
  test(`${engine ? "引擎" : "窗口"}一分钟内连续崩溃只自动重启三次，等待一次人工重试`, async () => {
    const desktop = await launch("engine");
    await desktop.evaluate(({ BrowserWindow, dialog }) => {
      const messages: string[] = [];
      Reflect.set(globalThis, "messages", messages);
      Reflect.set(globalThis, "loads", 1);
      BrowserWindow.getAllWindows()[0]?.webContents.on("did-finish-load", () => {
        Reflect.set(globalThis, "loads", Reflect.get(globalThis, "loads") + 1);
      });
      dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
        if (options?.type === "error") {
          messages.push(options.message);
          await new Promise<void>((resolve) => Reflect.set(globalThis, "retry", resolve));
        }
        return { response: 1, checkboxChecked: false };
      };
    });
    const count = () =>
      desktop.evaluate((_, key) => Reflect.get(globalThis, key), engine ? "engineReady" : "loads");
    for (let i = 1; i <= 4; i++) {
      await expect.poll(count).toBe(i);
      await desktop.evaluate(({ BrowserWindow }, engine) => {
        if (engine) (Reflect.get(globalThis, "testEngine") as Electron.UtilityProcess).kill();
        else BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer();
      }, engine);
    }
    const messages = () => desktop.evaluate(() => Reflect.get(globalThis, "messages"));
    await expect
      .poll(messages)
      .toEqual([
        engine
          ? "任务引擎在一分钟内多次停止，已暂停自动重启"
          : "窗口在一分钟内多次停止，已暂停自动重开",
      ]);
    expect(await count()).toBe(4);
    await desktop.evaluate(() => Reflect.get(globalThis, "retry")());
    await expect.poll(count).toBe(5);
    expect(await messages()).toHaveLength(1);
  });
}

test("样式救援独立于页面，QQ 截图键不触发，原生提示可以恢复", async () => {
  const desktop = await launch();
  await page.evaluate(async () => {
    const { id } = await window.olivercode.appearance.put({
      kind: "css",
      value: ".say { line-height: 1.9; }",
    });
    await window.olivercode.settings.set({ cssEnabled: true, appearance: { css: id } });
  });
  await expect(page.locator(".win")).toHaveCSS("--user-reply-line-height", "1.9");
  async function send(old: boolean) {
    await desktop.evaluate(({ BrowserWindow }, legacy) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.focus();
      const input = {
        keyCode: legacy ? "A" : "F8",
        modifiers: legacy ? (["control", "alt"] as const) : (["control", "shift"] as const),
      };
      for (const type of ["keyDown", "keyUp"] as const)
        win?.webContents.sendInputEvent({
          type,
          keyCode: input.keyCode,
          modifiers: [...input.modifiers],
        });
    }, old);
  }
  await send(true);
  await expect(page.locator(".win")).toHaveCSS("--user-reply-line-height", "1.9");
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "promptMessage"))).toBeUndefined();
  await send(false);
  await expect.poll(async () => (await saved()).cssEnabled).toBe(false);
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "promptMessage")))
    .toBe("已停用自定义 CSS");
  await page.evaluate(() => window.olivercode.settings.set({ cssEnabled: true }));
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      Reflect.set(globalThis, "restored", true);
      return { response: 1, checkboxChecked: false };
    };
  });
  await send(false);
  await expect.poll(() => desktop.evaluate(() => Reflect.get(globalThis, "restored"))).toBe(true);
  await expect.poll(async () => (await saved()).cssEnabled).toBe(true);
  await expect(page.locator(".win")).toHaveCSS("--user-reply-line-height", "1.9");
});

test("高级样式只作用于内容，不能覆盖同意、身份、权限、设置和系统按钮", async () => {
  await launch();
  // CI displays are 1024 wide, where a task folds away the sidebar and its settings button.
  await page.setViewportSize({ width: 1440, height: 900 });
  await create();
  const danger = approval();
  const check = async () =>
    page.evaluate(() => {
      const ids = [
        ".hd",
        ".oc-request",
        ".oc-request .btn",
        ".oc-choices",
        ".oc-model",
        ".oc-side .row .av",
      ];
      const values = ids
        .map((id) => document.querySelector(id))
        .filter((node): node is Element => !!node);
      return values.map((node) => {
        const css = getComputedStyle(node);
        return [css.color, css.backgroundColor, css.letterSpacing, css.fontSize];
      });
    });
  const initial = await check();
  expect(initial.length).toBeGreaterThanOrEqual(3);
  await page.evaluate(async () => {
    const { id } = await window.olivercode.appearance.put({
      kind: "advanced",
      value: "*, .hd, .oc-request, .sheet { letter-spacing: 3px; }",
    });
    await window.olivercode.settings.set({
      cssEnabled: true,
      appearance: { advancedCss: id, styleMode: "advanced" },
    });
  });
  await expect(page.locator(".oc-composer textarea")).toHaveCSS("letter-spacing", "3px");
  expect(await check()).toEqual(initial);
  await expect(danger).toBeVisible();
  await button("设置").first().click();
  await button("外观").click();
  await expect(page.getByRole("switch", { name: "高级模式", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(await button("外观").evaluate((el) => getComputedStyle(el).letterSpacing)).not.toBe("3px");
  await button("编辑高级样式").click();
  const sheet = dialog("高级 CSS");
  const editor = sheet.locator("textarea.fld");
  expect(await editor.evaluate((el) => getComputedStyle(el).letterSpacing)).not.toBe("3px");
  for (const rule of [
    '@import "https://example.invalid/rejected";p{color:red}',
    ".oc-say{background:url(https://example.invalid/rejected)}",
    'p{background-image:image-set("https://example.invalid/rejected" 1x)}',
    'p{background:src("file:///ignored")}',
    '@font-face{font-family:hidden;src:local("Arial")}',
    "p{position:fixed}",
    "p{position:absolute}",
    "p{pointer-events:none}",
    "p{z-index:1}",
    'p{content:"允许"}',
    "p{color:red!important}",
    "p{display:none}",
    "p{transform:translateY(-30px)}",
    "p{opacity:0}",
    ":root{--btn:red}",
    ".oc-say:has(.need){color:red}",
    "p{color:red;.need{display:none}}",
    "p{color:var(--btn)}",
    "p{line-height:0}",
    "p{margin:-30px}",
    "p{font-size:300px}",
    ".oc-say::after{content:attr(title)}",
    "p{background-image:u\\72l(test)}",
  ]) {
    await editor.fill(rule);
    await expect(sheet.getByRole("button", { name: "试用 10 秒" }), rule).toBeDisabled();
  }
  await editor.fill(
    ".oc-say p { font-weight: 700; } .me > div { padding: 4px; border: 1px solid teal; }",
  );
  await button("试用 10 秒").click();
  await expect(sheet.locator(".look-sample .oc-say p")).toHaveCSS("font-weight", "700");
  await sheet.getByRole("button", { name: "撤回" }).click();
  await expect(sheet).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(new ErrorEvent("error", { message: "模拟渲染错误" })),
  );
  await expect.poll(async () => (await saved()).cssEnabled).toBe(false);
});

async function windowMemory(desktop: ElectronApplication) {
  return desktop.evaluate(async ({ app, BrowserWindow }) => {
    const pids = BrowserWindow.getAllWindows().map((w) => w.webContents.getOSProcessId());
    const samples = [];
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const metrics = app.getAppMetrics();
      samples.push({
        total: metrics.reduce((n, m) => n + m.memory.workingSetSize, 0),
        windows: pids.map((pid) => metrics.find((m) => m.pid === pid)?.memory.workingSetSize),
      });
    }
    return { pids, samples };
  });
}
async function detachWindow(desktop: ElectronApplication) {
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (first, second?: Electron.MessageBoxOptions) => {
      const options = second ?? (first as Electron.MessageBoxOptions);
      return { response: options.buttons?.includes("继续打开") ? 1 : 0, checkboxChecked: false };
    };
  });
  // A narrow window with a panel open hides the sidebar, as on the CI machines.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(".oc-side [data-task]").first().click({ button: "right" });
  const next = desktop.waitForEvent("window", { timeout: 8000 });
  await button("在独立窗口打开").click();
  const child = await next;
  child.on("pageerror", (e) => errors.push(e.message));
  await expect(child.locator(".oc-task")).toBeVisible({ timeout: 8000 });
  await expect(button("前往任务窗口")).toBeVisible();
  return child;
}
test("独立任务窗口交接审批和草稿，只创建一个窗口", async () => {
  const desktop = await launch();
  await create();
  const edit = (p: Page) => p.locator(".oc-task textarea").first();
  await edit(page).fill("分离时保存");
  const id = await page.locator(".oc-side [data-task]").first().getAttribute("data-task");
  if (!id) throw new Error("missing task");
  const before = await windowMemory(desktop);
  const child = await detachWindow(desktop);
  await expect(edit(child)).toHaveValue("分离时保存");
  const started = Date.now();
  const tool = await child.evaluate(
    async () => (await window.olivercode.tools.list({})).tools[0]?.manifest.name,
  );
  if (!tool) throw new Error("missing built-in tools");
  await edit(child).fill("/");
  await expect(
    child.locator(".oc-suggestions").getByText(tool, { exact: true }).first(),
  ).toBeVisible();
  console.log("独立窗口打开工具菜单毫秒", Date.now() - started);
  await edit(child).press("Escape");
  await edit(child).fill("分离时保存");
  await child.locator(".oc-task-head").getByRole("button", { name: "更多" }).click();
  await child.getByText("这项任务的外接工具和技能", { exact: true }).click();
  const sheet = child.getByRole("dialog", { name: "这项任务的外接工具和技能" });
  await expect(sheet.getByText("OliverCode 自带的工具")).toBeVisible();
  const browser = sheet.getByRole("button", { name: /^browser，/ });
  await browser.click();
  await child.locator(".settings-option").getByText("关", { exact: true }).click();
  await expect(browser).toHaveText("关");
  await browser.click();
  await child.locator(".settings-option").getByText("继承", { exact: true }).click();
  await expect(browser).toContainText("继承");
  await sheet.getByRole("button", { name: "完成" }).click();
  expect(
    await child.evaluate(async (taskId) => {
      const { shell, speech, issues, connect } = window.olivercode;
      const denied = () => false;
      const ok = () => true;
      return Promise.all([
        shell.previewPending({ taskId }).then(ok, denied),
        speech.status({}).then(ok, denied),
        issues.links({ taskId }).then(ok, denied),
        connect.status({}).then(ok, denied),
        speech.recordings({}).then(ok, denied),
        shell.previewPending({ taskId: "other" }).then(ok, denied),
      ]);
    }, id),
  ).toEqual([true, true, true, false, false, false]);
  console.log("任务窗口工作集 KiB", JSON.stringify({ before, after: await windowMemory(desktop) }));
  const write = await page.evaluate(
    async (taskId) =>
      window.olivercode.engine
        .request({
          type: "draft",
          taskId,
          key: "main",
          write: {
            revision: 0,
            images: [],
            body: {
              kind: "composer",
              text: "不能写入",
              start: 0,
              end: 0,
              direction: "none",
              scroll: 0,
              parts: [],
              stack: [],
              settings: {},
            },
          },
        })
        .then(
          () => "ok",
          () => "blocked",
        ),
    id,
  );
  expect(write).toBe("blocked");
  await button("前往任务窗口").click();
  expect(desktop.windows()).toHaveLength(2);
  await child.getByRole("button", { name: /^仅这一次/ }).click();
  await expect(child.getByRole("region", { name: "对话记录" })).toContainText("写好了。");
  await edit(child).fill("窗口收回时保存");
  await child.getByRole("button", { name: "收回主窗口" }).click();
  await expect(edit(page)).toHaveValue("窗口收回时保存");
  await completed();
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
});
test("独立任务窗口沿用终端，点关闭后仍是同一进程", async () => {
  // Without one, zsh opens a setup questionnaire that swallows the first key.
  await writeFile(join(data, ".zshrc"), "");
  const desktop = await launch("engine");
  await create();
  await approve();
  await button("新开一个终端").first().click();
  const see = async (p: Page, tag: string) => {
    await p.locator(".xterm-screen").click();
    await p.keyboard.type(
      process.platform === "win32" ? `[Console]::WriteLine("${tag} $PID")` : `echo "${tag} $$"`,
    );
    await p.keyboard.press("Enter");
    const rows = p.locator(".xterm-rows");
    const result = new RegExp(`${tag} (\\d+)`);
    // PowerShell alone can take many seconds to open on a busy machine.
    await expect(rows).toContainText(result, { timeout: 25_000 });
    return (await rows.textContent())?.match(result)?.[1];
  };
  const pid = await see(page, "before");
  const before = await windowMemory(desktop);
  const child = await detachWindow(desktop);
  await expect(child.locator(".xterm-rows")).toContainText(`before ${pid}`);
  console.log("终端窗口工作集 KiB", JSON.stringify({ before, after: await windowMemory(desktop) }));
  await button("前往任务窗口").click();
  expect(await see(child, "during")).toBe(pid);
  const childWindow = await desktop.browserWindow(child);
  await childWindow.evaluate((win) => win.close());
  expect(await see(page, "after")).toBe(pid);
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
});
test("独立任务窗口打开网页时携带草稿回到主窗口", async () => {
  const desktop = await launch();
  await create();
  await approve();
  const child = await detachWindow(desktop);
  await child.locator(".oc-task textarea").first().fill("查看网页后继续");
  await child.getByRole("button", { name: "文件", exact: true }).first().click();
  const preview = (p: Page) =>
    p.locator(".oc-detail .tabs").getByRole("button", { name: "预览", exact: true });
  await preview(child).click();
  await expect(preview(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".oc-task textarea").first()).toHaveValue("查看网页后继续");
  expect(desktop.windows()).toHaveLength(1);
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
});
test("独立任务窗口定位主窗引用，应用退出后重开保留未发草稿", async () => {
  const desktop = await launch();
  await create();
  await approve();
  const citation = await page
    .locator("[data-source]")
    .filter({ hasText: "写好了。" })
    .last()
    .evaluate((el) => {
      const { source, turn, task } = (el as HTMLElement).dataset;
      if (!source || !turn || !task) throw new Error("missing source");
      return {
        taskId: task,
        entryId: source,
        turnId: turn,
        start: 0,
        text: "写好了。",
        before: "",
        after: "",
      };
    });
  const child = await detachWindow(desktop);
  await page.evaluate(async (citation) => {
    const api = window.taskWindows;
    if (!api) throw new Error("missing task window bridge");
    await api.request({
      type: "focus",
      route: { page: "task", taskId: citation.taskId, citation },
    });
  }, citation);
  await expect.poll(() => child.evaluate(() => CSS.highlights.has("quote"))).toBe(true);
  await child.locator(".oc-task textarea").first().fill("下次接着写");
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
  const reopened = await launch();
  await page.locator(".oc-side [data-task]").first().click();
  await expect(page.locator(".oc-task textarea").first()).toHaveValue("下次接着写");
  await requestQuit(reopened);
  await finish(reopened);
  await checkStopped();
});

test("网络代理默认跟随系统，错误地址不能试连，切换不用后保留", async () => {
  await writeFile(join(data, "settings.json"), JSON.stringify({ welcomed: true, theme: "light" }));
  const desktop = await launch();
  await button("设置").first().click();
  await page.locator(".settings-side").getByRole("button", { name: "AI", exact: true }).click();
  const group = page.locator(".ai-proxy");
  await expect(button("跟随系统").first()).toBeVisible();
  await expect(group.getByRole("button", { name: "跟随系统" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot("网络代理-浅色-宽");
  // Only replace the test process's resolver, never the OS or Electron proxy settings.
  // Both CONNECT handlers reject before TLS. Neither mock forwards a request.
  const endpoints: string[] = [];
  const mocks = [407, 502].map((code) =>
    createServer().on("connect", (req, socket) => {
      endpoints.push(req.url ?? "");
      socket.end(`HTTP/1.1 ${code} Mock\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    }),
  );
  try {
    expect((await page.evaluate(() => window.olivercode.shell.getProxy({}))).inherited).toBe(false);
    await desktop.evaluate(() => {
      const dns = process.getBuiltinModule("node:dns/promises");
      if (!dns) throw new Error("no_dns_mock");
      Reflect.set(dns, "lookup", async () => [{ address: "203.0.113.2", family: 4 }]);
      process.getBuiltinModule("node:module")?.syncBuiltinESMExports();
    });
    for (const [i, mock] of mocks.entries()) {
      mock.listen(0, "127.0.0.1");
      await once(mock, "listening");
      const address = mock.address();
      if (!address || typeof address === "string") throw new Error("no_port");
      const port = address.port;
      await desktop.evaluate(({ session }, port) => {
        session.defaultSession.resolveProxy = async () => `PROXY 127.0.0.1:${port}`;
      }, port);
      expect(endpoints.length).toBe(i * 3);
      const begin = Date.now();
      await group.getByRole("button", { name: "试一下" }).click();
      await expect(group.getByText(i === 0 ? /代理拒绝了登录/ : /连接失败/)).toHaveCount(3);
      await expect(group.getByText(`http://127.0.0.1:${port} ·`)).toHaveCount(3);
      await expect(group.getByText(/毫秒/)).toHaveCount(3);
      // With nothing installed yet, the two most common programs stand in.
      expect(endpoints.slice(-3).sort()).toEqual([
        "chatgpt.com:443",
        "claude.ai:443",
        "github.com:443",
      ]);
      console.log(`试连三站第 ${i + 1} 次 ${Date.now() - begin} 毫秒`);
    }
  } finally {
    for (const mock of mocks)
      if (mock.listening) {
        mock.close();
        await once(mock, "close");
      }
  }

  await group.getByRole("button", { name: "自己填" }).click();
  const field = group.getByLabel("代理地址");
  await field.fill("127.0.0.1:99999");
  await expect(group.getByText(/请填主机和端口/)).toBeVisible();
  await expect(group.getByRole("button", { name: "试一下" })).toBeDisabled();
  await field.fill("127.0.0.1:7890");
  await expect(group.getByRole("button", { name: "试一下" })).toBeEnabled();
  await page.setViewportSize({ width: 1120, height: 660 });
  await shot("网络代理-浅色-窄");
  await page.evaluate(() => window.olivercode.settings.set({ theme: "dark" }));
  await expect(page.locator(".win")).toHaveAttribute("data-theme", "dark");
  await shot("网络代理-深色-窄");
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot("网络代理-深色-宽");
  await group.getByRole("button", { name: "不用", exact: true }).click();
  await group.getByRole("button", { name: "保存" }).click();
  await expect
    .poll(async () => (await page.evaluate(() => window.olivercode.shell.getProxy({}))).mode)
    .toBe("direct");
  await requestQuit(desktop);
  await finish(desktop);
  await launch();
  expect(await page.evaluate(() => window.olivercode.shell.getProxy({}))).toMatchObject({
    mode: "direct",
  });
});

test("窗口截图只取一次模拟画面，简报在独立的无脚本窗口打开，演示不联网写文案", async () => {
  await writeFile(
    join(data, "settings.json"),
    JSON.stringify({ welcomed: true, capture: { enabled: true, sound: false } }),
  );
  const desktop = await launch();
  // Stub both native enumeration and the video source. Never list or capture a real window.
  await desktop.evaluate(({ desktopCapturer, systemPreferences, nativeImage }) => {
    systemPreferences.getMediaAccessStatus = () => "granted";
    desktopCapturer.getSources = async (options) => {
      if (options.types.join(",") !== "window") throw Error("unexpected_screen");
      return [
        {
          id: "window:123:0",
          name: "模拟订单页",
          display_id: "",
          appIcon: nativeImage.createEmpty(),
          thumbnail: nativeImage.createEmpty(),
        },
      ];
    };
  });
  const mode = await page.evaluate(async () => {
    const { text } = window.olivercode;
    if ((await text.list({})).length) throw Error("unexpected_services");
    return text
      .models({ protocol: "compatible", address: "http://127.0.0.1:1/v1", key: "fake-only" })
      .then(
        () => "connected",
        (e) => String(e),
      );
  });
  expect(mode).toContain("simulation_only");
  if (process.platform === "darwin") {
    await desktop.evaluate(({ systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => "denied";
    });
    await button("截取其他窗口").click();
    await expect(page.getByRole("alert")).toContainText("隐私与安全性");
    await dialog("选择要截图的窗口").getByText("取消").click();
    await desktop.evaluate(({ systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => "granted";
    });
  }
  if (
    process.platform !== "linux" ||
    !(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === "wayland")
  ) {
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 360;
        canvas.height = 200;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error();
        ctx.fillText("Order 0042", 15, 25);
        const stream = canvas.captureStream(5);
        Reflect.set(window, "testCaptureStream", stream);
        return stream;
      };
    });
    await button("截取其他窗口").click();
    await button("模拟订单页").click();
    await expect(button("放进草稿")).toBeVisible();
    expect(
      await page.evaluate(() => {
        const stream = Reflect.get(window, "testCaptureStream") as MediaStream;
        return stream.getVideoTracks()[0]?.readyState;
      }),
    ).toBe("ended");
    await dialog("检查截图").getByText("取消").click();
    await expect(page.locator(".oc-mask")).toHaveCount(0);
    await expect(page.locator('img[src^="data:image/png"]')).toHaveCount(0);
  }
  const reply = await page.evaluate(() =>
    window.olivercode.shell.showVisual({
      dark: false,
      visual: {
        kind: "page",
        title: "门店简报",
        alt: "模拟数据",
        tokens: [{ tag: "p" }, "门店销量", { end: "p" }],
      },
    }),
  );
  expect(reply.ok).toBe(true);
  const isolation = await desktop.evaluate(({ BrowserWindow, session }) => {
    const child = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith("data:text/html"),
    );
    if (!child) return;
    const prefs = Reflect.get(child.webContents, "getLastWebPreferences").call(
      child.webContents,
    ) as Electron.WebPreferences;
    return {
      isolated: child.webContents.session !== session.defaultSession,
      scripts: prefs.javascript,
      sandbox: prefs.sandbox,
      preload: !!prefs.preload,
      node: prefs.nodeIntegration,
      title: child.webContents.getTitle(),
    };
  });
  expect(isolation).toEqual({
    isolated: true,
    scripts: false,
    sandbox: true,
    preload: false,
    node: false,
    title: "门店简报",
  });
  await requestQuit(desktop);
  await finish(desktop);
});

async function serviceTask(web: boolean) {
  await launch(web ? "service-dev" : "service-test");
  await page.setViewportSize(web ? { width: 1440, height: 900 } : { width: 1120, height: 660 });
  const theme: "light" | "dark" = web ? "light" : "dark";
  await page.evaluate((theme) => window.olivercode.settings.set({ theme }), theme);
  await expect(page.locator(".win")).toHaveAttribute("data-theme", theme);
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await page.getByRole("textbox").fill(web ? "帮我把网站跑起来看看" : "跑完测试，把算错的地方改好");
  await button("发送").click();
  return page.locator(".oc-commands");
}

test("后台网站释放文件夹后能查看输出、预览和停止", async () => {
  const commands = await serviceTask(true);
  await expect(commands).toContainText("npm run dev");
  await expect(commands.getByRole("button", { name: "打开网页" })).toBeVisible({ timeout: 12000 });
  await expect(button("发送")).toBeVisible({ timeout: 12000 });
  await commands.getByRole("button", { name: "查看输出" }).click();
  await expect(commands).toContainText(/本地预览 http:\/\/127\.0\.0\.1:\d+/);
  await shot("第二轮-后台网站-浅色-宽");
  await commands.getByRole("button", { name: "打开网页" }).click();
  await expect(page.getByRole("textbox", { name: "网页地址" })).toHaveValue(/127\.0\.0\.1:/);
  await commands.getByRole("button", { name: "停止这条命令" }).click();
  await expect(commands).toHaveCount(0);
});
test("后台测试等待、插话、同意修复并撤回", async () => {
  await writeFile(join(project, "answer.txt"), "0");
  const commands = await serviceTask(false);
  await expect(commands).toContainText("等后台命令跑完", { timeout: 12000 });
  await expect(commands.getByRole("button", { name: "不等了" })).toBeEnabled();
  await commands.getByRole("button", { name: "查看输出" }).click();
  await expect(commands).toContainText("已通过 12 项");
  await shot("第二轮-等测试-深色-窄");
  await page.getByRole("textbox").fill("先说明下测试结果");
  await page.getByRole("textbox").press("Enter");
  await expect(page.getByRole("region", { name: "对话记录" })).toContainText("收到补充。");
  await writeFile(join(project, ".finish"), "");
  await page
    .getByRole("region", { name: "操作详情" })
    .getByRole("button", { name: /^允许/ })
    .click({ timeout: 10000 });
  await expect(page.getByRole("region", { name: "对话记录" })).toContainText("已修好，测试通过。");
  await expect.poll(() => readFile(join(project, "answer.txt"), "utf8")).toBe("42");
  await button("看改动").first().click();
  await page
    .getByRole("complementary", { name: "改动" })
    .getByRole("button", { name: "撤回", exact: true })
    .click();
  await page.getByRole("button", { name: /撤回 \d+ 个文件/ }).click();
  await expect.poll(() => readFile(join(project, "answer.txt"), "utf8")).toBe("0");
});

test("后台网站存档和删除前提醒，撤回可先停服务", async () => {
  const commands = await serviceTask(true);
  // The send button is also there for a moment before the turn begins. Wait for the server.
  await expect(commands.getByRole("button", { name: "打开网页" })).toBeVisible({ timeout: 12000 });
  await expect(button("发送")).toBeVisible({ timeout: 12000 });
  await page.evaluate(() =>
    window.olivercode.settings.set({ confirmArchive: false, confirmDelete: false }),
  );
  const row = page.locator(".oc-side button[data-task]").first();
  for (const action of ["删除", "存档"]) {
    await row.click({ button: "right" });
    if (action === "存档") await button("整理").click();
    await button(action).click();
    await expect(page.getByText(/这会停止任务中仍在运行的后台命令/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(commands.getByRole("button", { name: "打开网页" })).toBeEnabled();
  }
  await button("看改动").first().click();
  await page
    .getByRole("complementary", { name: "改动" })
    .getByRole("button", { name: "撤回", exact: true })
    .click();
  await expect(page.getByText(/可能会把撤回的文件重新写回来/)).toBeVisible();
  await button("先停掉再撤回").click();
  await expect(commands).toHaveCount(0);
  await expect.poll(() => existsSync(join(project, "index.html"))).toBe(false);
});

test("后台测试不等了以后只能手动继续", async () => {
  const commands = await serviceTask(false);
  await commands.getByRole("button", { name: "不等了" }).click({ timeout: 12000 });
  await expect(button("发送")).toBeVisible();
  await writeFile(join(project, ".finish"), "");
  await expect(commands).toContainText("它想接着做，点继续");
  await expect(page.getByRole("region", { name: "操作详情" })).toHaveCount(0);
  await commands.getByRole("button", { name: "继续" }).click();
  await expect(page.getByRole("region", { name: "对话记录" })).toContainText("收到补充。");
});

test("连接底座：真窗口回环配对、同意模拟写入、查回执、断开和停听", async () => {
  const { REMOTE_PATH, remoteClient, remoteKey } = await import("@olivercode/contracts");
  const desktop = await launch();
  await create();
  await showSidebar();
  await button("设置").first().click();
  await page.locator(".settings-side").getByRole("button", { name: "手机和其他电脑" }).click();
  const enable = page.getByRole("switch", { name: "允许设备连接" });
  await expect(enable).toHaveAttribute("aria-checked", "false");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("no_loopback");
  // Avoid asking the host OS for real gateway information in the network selector.
  await page.evaluate(async (port) => {
    const remote = window.olivercode.remote;
    const { planId } = await remote.plan({ mode: "local", port });
    await remote.enable({ planId });
  }, address.port);
  await expect(enable).toHaveAttribute("aria-checked", "true");
  const invite = await page.evaluate(() => window.olivercode.remote.invite({}));
  const { origin, hash } = new URL(invite.url);
  expect(origin).toBe(`http://127.0.0.1:${address.port}`);
  const [hostId, code] = hash.slice(6).split(".");
  if (!hostId || !code) throw new Error("missing_invitation");
  const client = remoteClient(
    async (message) => {
      const res = await fetch(origin + REMOTE_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(message),
      });
      return res.json();
    },
    await remoteKey(),
    hostId,
  );
  const pair = await client.request({ type: "pair", name: "测试手机", kind: "phone", code });
  if (pair.type !== "pair") throw new Error("missing_pair");
  await expect(page.getByText("测试手机 想连接")).toBeVisible();
  const digits = await page.locator(".remote-verify b").textContent();
  expect(digits?.replaceAll(" ", "") === pair.request.digits).toBeTruthy();
  expect(await client.request({ type: "tasks" })).toEqual({ type: "error", code: "pending" });
  await page.getByRole("switch", { name: "回答和同意" }).click();
  await button("允许").click();
  await expect(button("断开这部手机")).toBeVisible();
  const tasks = await client.request({ type: "tasks" });
  if (tasks.type !== "tasks" || !tasks.tasks[0]) throw new Error("missing_task");
  const { taskId, turnId } = tasks.tasks[0];
  const view = await client.request({ type: "conversation", taskId });
  if (view.type !== "conversation") throw new Error("missing_conversation");
  const card = view.entries.find((e) => e.kind === "approval");
  const option = card?.options.find((o) => o.kind === "allow_once");
  if (!card || !option) throw new Error("missing_approval");
  const commandId = randomUUID();
  await client.request({
    type: "approve",
    taskId,
    turnId,
    commandId,
    requestId: card.requestId,
    optionId: option.optionId,
  });
  await expect.poll(() => existsSync(output())).toBe(true);
  expect(await client.request({ type: "receipt", commandId })).toMatchObject({ status: "done" });
  await button("断开这部手机").click();
  await button("断开").click();
  await expect(page.getByText("还没有配对的设备")).toBeVisible();
  expect(await client.request({ type: "tasks" })).toEqual({ type: "error", code: "unpaired" });
  await requestQuit(desktop);
  await finish(desktop);
  await checkStopped();
  await expect(fetch(origin)).rejects.toThrow();
  const logs = await readLog(data);
  expect(logs.includes(code) || logs.includes("#pair=")).toBeFalsy();
});

test("工作流重开后从等你接着做，命令和任务分别确认", async () => {
  const desktop = await launch();
  await start();
  await button("选择文件夹").click();
  await button("其他文件夹").click();
  await button("信任").click();
  await showSidebar();
  await button("自动").click();
  await button("工作流").click();
  await expect(page.getByText("还没有工作流")).toBeVisible();
  const command = "echo checked > flow-check.txt";
  await page.evaluate(
    ({ projectDir, command }) =>
      window.olivercode.flows.save({
        projectDir,
        revision: 0,
        definition: {
          version: 1,
          agentId: "test",
          title: "核对订单",
          steps: [
            {
              id: "ask",
              kind: "ask",
              title: "看差额",
              question: "差额核对过了吗？",
              requireAnswer: true,
            },
            { id: "command", kind: "command", title: "记下结果", command },
            { id: "send", kind: "ai", title: "准备发给店长", prompt: "整理成一份文稿" },
          ],
        },
      }),
    { projectDir: project, command },
  );
  await button("先试一次").click();
  await expect(button("继续")).toBeDisabled();
  const pending = () =>
    page.evaluate(async () => (await window.olivercode.flows.pending({})).items);
  const [item] = await pending();
  if (!item) throw new Error("missing_flow_question");
  await requestQuit(desktop);
  await finish(desktop);
  const reopened = await launch();
  expect(await pending()).toEqual([item]);
  await button("1 个等你").click();
  await page.locator("button.row").filter({ hasText: "差额核对过了吗" }).click();
  await page.getByRole("textbox", { name: "回答" }).fill("已核对");
  await button("继续").click();
  const sheet = page.locator(".fl-sheet");
  const line = sheet.locator("button.sr").filter({ hasText: "记下结果" });
  await expect(line).toBeVisible();
  if ((await line.getAttribute("aria-expanded")) !== "true") await line.click();
  await expect(sheet.locator("pre")).toHaveText(command);
  await button("核对命令").click();
  await expect
    .poll(() => reopened.evaluate(() => Reflect.get(globalThis, "promptMessage")))
    .toBe("允许工作流运行这条命令？");
  expect(existsSync(join(project, "flow-check.txt"))).toBe(false);
  expect(await pending()).toHaveLength(1);
  await reopened.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await button("核对命令").click();
  const ai = sheet.locator("button.sr").filter({ hasText: "准备发给店长" });
  await expect(ai).toBeVisible();
  if ((await ai.getAttribute("aria-expanded")) !== "true") await ai.click();
  expect((await readFile(join(project, "flow-check.txt"), "utf8")).trim()).toBe("checked");
  expect(await pending()).toHaveLength(0);
  await sheet.getByText("看对话").click();
  await expect(approval()).toBeVisible();
  expect(existsSync(output())).toBe(false);
  await approve();
  await expect
    .poll(() =>
      page.evaluate(
        async (runId) => (await window.olivercode.flows.read({ runId })).state,
        item.runId,
      ),
    )
    .toBe("done");
  expect((await trace()).match(/^prompt$/gm)).toHaveLength(1);
});
