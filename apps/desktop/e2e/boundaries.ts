// These checks deliberately send requests the UI never generates. User workflows
// are exercised separately with real controls in desktop.spec.ts.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Request, ToolManifest } from "@olivercode/contracts";
import { type ElectronApplication, expect, type Page } from "@playwright/test";

export async function checkBoundaries(
  desktop: ElectronApplication,
  page: Page,
  project: string,
  data: string,
) {
  const request = (input: Request) =>
    page.evaluate((message) => window.olivercode.engine.request(message), input);
  expect(
    await page.evaluate(() => [
      typeof process,
      typeof require,
      "ipcRenderer" in window,
      "updateSettings" in window.olivercode.engine,
      "importConversation" in window.olivercode.engine,
      "listSeeds" in window.olivercode.tools,
    ]),
  ).toEqual(["undefined", "undefined", false, false, false, false]);
  expect(await page.evaluate(() => window.olivercode.shell.info({}))).not.toHaveProperty("realAI");
  await expect(
    page.evaluate(() => window.olivercode.shell.setRealAI({ enabled: true })),
  ).rejects.toThrow(/unsupported/);
  await expect(
    page.evaluate(() =>
      window.olivercode.terminal.login({
        terminalId: "signin",
        agentId: "codex",
        cols: 80,
        rows: 24,
      }),
    ),
  ).rejects.toThrow(/simulation_only/);
  await expect(
    page.evaluate(() => window.olivercode.setup.importScan({ path: "invalid" } as never)),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() =>
      window.olivercode.setup.importRun({ importIds: ["one"], ...{ path: "invalid" } }),
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(
      (projectDir) =>
        window.olivercode.terminal.create({
          projectDir,
          terminalId: "t",
          cols: 40,
          rows: 12,
          ...{ shell: "invalid", env: { PATH: "invalid" } },
        }),
      project,
    ),
  ).rejects.toThrow();
  await writeFile(join(project, "阅读.txt"), "ok");
  await writeFile(join(project, "程序.EXE"), "not-a-program");
  await desktop.evaluate(({ dialog, shell }, path) => {
    const opened: string[] = [];
    Reflect.set(globalThis, "opened", opened);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    shell.openPath = async (file) => {
      opened.push(`open:${file}`);
      return "";
    };
    shell.openExternal = async (url) => {
      opened.push(`url:${url}`);
    };
    shell.showItemInFolder = (file) => {
      opened.push(`show:${file}`);
    };
  }, project);
  const trust = { type: "trust", commandId: "trust", projectDir: project } as const;
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_win, options?: Electron.MessageBoxOptions) => {
      Reflect.set(globalThis, "trustDetail", options?.detail);
      return { response: 0, checkboxChecked: false };
    };
  });
  await expect(request(trust)).rejects.toThrow(/cancelled/);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "trustDetail"))).toContain(project);
  await expect(
    page.evaluate(
      (dir) =>
        window.olivercode.shell.openFile({ projectDir: dir, path: "阅读.txt", with: "default" }),
      project,
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.shell.openUrl({ url: "file:///test.txt" })),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() =>
      window.olivercode.shell.previewOpen({ previewId: "p", url: "javascript:void(0)" }),
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.settings.set({ gitPath: "invalid" })),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() =>
      window.olivercode.setup.addCustom({ name: "unavailable", command: "invalid" }),
    ),
  ).rejects.toThrow();
  await expect(
    page.evaluate(() => window.olivercode.terminal.input({ terminalId: "foo", data: "invalid" })),
  ).rejects.toThrow();
  const manifest = ToolManifest.parse({
    version: 1,
    name: "带文件夹",
    category: "office",
    prompts: ["查看模板"],
  });
  const saveFolder = (source: string) =>
    page.evaluate((input) => window.olivercode.tools.save(input), {
      manifest,
      addFiles: [{ source, path: "资料" }],
      removeFiles: [],
    });
  await expect(saveFolder(project)).rejects.toThrow(/file_not_selected/);
  expect(await page.evaluate(() => window.olivercode.shell.pickFolder({}))).toEqual({
    path: project,
  });
  const tool = await saveFolder(project);
  expect(tool.files.map((file) => file.path)).toContain("资料/阅读.txt");
  await expect(saveFolder(join(project, "阅读.txt"))).rejects.toThrow(/file_not_selected/);
  expect(await request(trust)).toMatchObject({ status: "done" });
  await desktop.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const imported = join(project, "导入");
  await mkdir(imported);
  expect(await request({ ...trust, projectDir: imported, commandId: "imported" })).toMatchObject({
    status: "done",
  });
  expect(await request({ type: "project", projectDir: imported })).toMatchObject({ trusted: true });
  for (const path of [join(data, "settings.json"), "../outside.txt"]) {
    await expect(
      request({
        type: "create",
        projectDir: project,
        agentId: "test",
        text: "附件",
        taskId: "blocked",
        commandId: "unselected",
        attachments: [{ type: "file", path }],
      }),
    ).rejects.toThrow(/file_not_selected|access_denied/);
  }
  expect(await request({ type: "tasks" })).toMatchObject({ tasks: [] });
  await expect(
    page.evaluate(() => window.olivercode.shell.pickSave({ name: "../foo", extension: "txt" })),
  ).rejects.toThrow();
  await page.evaluate(async (dir) => {
    const { shell } = window.olivercode;
    await shell.openFile({ projectDir: dir, path: "阅读.txt", with: "default" });
    await shell.openFile({ projectDir: dir, path: "程序.EXE", with: "default" });
    await shell.openUrl({ url: "https://example.test/" });
  }, project);
  expect(await desktop.evaluate(() => Reflect.get(globalThis, "opened"))).toEqual([
    `open:${join(project, "阅读.txt")}`,
    `show:${join(project, "程序.EXE")}`,
    "url:https://example.test/",
  ]);
  const dest = join(project, "导出.txt");
  await desktop.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, dest);
  expect(await page.evaluate(() => window.olivercode.shell.exportLogs({}))).toEqual({ path: dest });
  const lines = await readFile(dest, "utf8");
  expect(lines).toContain("ipc_rejected engine.request cancelled");
  expect(lines).toContain("ipc_rejected shell.openUrl access_denied");
  expect(lines).not.toContain(project);
  expect(lines).not.toContain("阅读.txt");
  await desktop.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.once("will-frame-navigate", (event) => {
      Reflect.set(globalThis, "navigationBlocked", event.defaultPrevented);
    });
  });
  await page.evaluate(() => {
    window.open("https://example.test/");
    location.href = "https://example.test/";
  });
  await expect
    .poll(() => desktop.evaluate(() => Reflect.get(globalThis, "navigationBlocked")))
    .toBe(true);
  expect(
    await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getURL(),
    ),
  ).toBe("olivercode://app/index.html");
  expect(await page.evaluate(() => location.href)).toBe("olivercode://app/index.html");
  expect(desktop.windows()).toHaveLength(1);
}
export async function checkDrop(page: Page, project: string) {
  const file = join(project, "附件.txt");
  await writeFile(file, "附件");
  const inspect = () =>
    page.evaluate((source) => window.olivercode.tools.inspect({ source }), file);
  await expect(inspect()).rejects.toThrow(/file_not_selected/);
  await expect(
    page.evaluate(
      (path) => window.olivercode.shell.pathForFile?.({ path } as unknown as File),
      file,
    ),
  ).rejects.toThrow(/invalid_file/);
  await expect(
    page.evaluate(() => window.olivercode.shell.pathForFile?.(new File(["fake"], "附件.txt"))),
  ).rejects.toThrow(/invalid_file/);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "dropped";
    document.body.append(input);
  });
  await page.locator("#dropped").setInputFiles(file);
  const result = await page.evaluate(async () => {
    const source = document.querySelector<HTMLInputElement>("#dropped")?.files?.[0];
    if (!source) throw new Error("missing_file");
    const data = new DataTransfer();
    data.items.add(source);
    const drop = new DragEvent("drop", { dataTransfer: data });
    const actual = drop.dataTransfer?.files[0];
    if (!actual) throw new Error("missing_drop");
    return window.olivercode.shell.pathForFile?.(actual);
  });
  expect(result).toBe(file);

  // The real toolbox now sees a selected file and checks its contents.
  await expect(inspect()).rejects.toThrow(/invalid_tool/);
}
