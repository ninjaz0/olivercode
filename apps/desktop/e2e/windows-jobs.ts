import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { processState } from "../../../packages/engine/test/process-state.ts";

const helper = join(import.meta.dirname, "job-child.cjs");
const names = ["root", "normal", "detached", "branch", "leaf"];

interface Fixture {
  app: ElectronApplication;
  page: Page;
  root: string;
  project: string;
  env: NodeJS.ProcessEnv;
  forget: () => void;
}
type Open = (dir: string) => Promise<Fixture>;

export function windowsJobs(base: string, open: Open) {
  test.describe("Windows Job", () => {
    let dir: string;
    test.beforeAll(async () => {
      // The original release is never modified, including on an interrupted run.
      dir = await realpath(await mkdtemp(join(tmpdir(), "OliverCode 作业-")));
      await cp(base, dir, { recursive: true });
      const entry = join(dir, "resources/app/fake.mjs");
      const source = await readFile(entry, "utf8");
      const hook = 'log("prompt");';
      expect(source.split(hook)).toHaveLength(2);
      const probe = `{
      const {createRequire}=await import("node:module");
      const {dirname,basename}=await import("node:path");
      const start=createRequire(import.meta.url)(${JSON.stringify(helper)});
      start(dirname(process.cwd()),basename(process.cwd())==="第二个项目"?"B":"A","root");
    }`;
      await writeFile(
        entry,
        source.replace(hook, () => hook + probe),
      );
    });
    test.afterAll(async () => {
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    for (const action of [
      "stop",
      "quit",
      "root-exit",
      "terminal",
      "kill-engine",
      "kill-app",
      "parallel",
    ]) {
      test(action, async () => {
        const { app, page, root, project, env, forget } = await open(dir);
        const engine = await app.evaluate(
          ({ app }) => app.getAppMetrics().find((m) => m.name === "OliverCode Engine")?.pid,
        );
        expect(engine).toBeGreaterThan(1);
        const external = spawn(join(dir, "OliverCode.exe"), [helper, root, "other", "outside"], {
          cwd: root,
          env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
          stdio: "ignore",
          windowsHide: true,
        });
        const marker = (stem: string) => join(root, stem);
        // Keep checking the original PIDs even if a file disappears on shutdown.
        const seen = new Map<string, number>();
        const ports = new Map<string, number>();
        const state = async (name: string) => {
          const roles = name === "other" ? ["outside"] : [...names, "parent"];
          const values: Record<string, string> = {};
          for (const role of roles) {
            const file = marker(`${name}-${role}.pid`);
            if (!seen.has(file) && existsSync(file)) {
              const pid = Number(await readFile(file, "utf8"));
              if (pid > 1) seen.set(file, pid);
            }
            const pid = seen.get(file);
            if (pid) values[role] = `${pid} ${processState(pid)}`;
          }
          return values;
        };
        const live = async (name: string) => {
          const since = Date.now();
          const roles = name === "other" ? ["outside"] : ["root", "normal", "detached", "leaf"];
          await expect
            .poll(async () => {
              const s = await state(name);
              if (name === "T" || name === "U") {
                const port = Number(await readFile(marker(`${name}-port`), "utf8").catch(() => ""));
                if (!port) return false;
                ports.set(name, port);
              }
              for (const role of roles) {
                const beat = Number(
                  await readFile(marker(`${name}-${role}.live`), "utf8").catch(() => ""),
                );
                if (beat <= since || !s[role]?.endsWith(" running")) return false;
              }
              return (
                name === "other" || (s.branch?.endsWith(" gone") && s.parent?.endsWith(" running"))
              );
            })
            .toBe(true);
          const port = ports.get(name);
          if (port) {
            const socket = connect(port, "127.0.0.1");
            await once(socket, "connect");
            socket.destroy();
            console.log("OC-listen", action, name, port);
          }
          console.log("OC-live", action, name, JSON.stringify(await state(name)));
        };
        const gone = async (name: string) => {
          try {
            await expect
              .poll(async () =>
                Object.values(await state(name)).filter((x) => !x.endsWith(" gone")),
              )
              .toEqual([]);
            expect(existsSync(marker(`${name}-timeout`))).toBe(false);
            const port = ports.get(name);
            if (port) {
              const server = createServer().listen(port, "127.0.0.1");
              await once(server, "listening");
              server.close();
              console.log("OC-released", action, name, port);
            }
          } finally {
            console.log("OC-after", action, name, JSON.stringify(await state(name)));
          }
        };
        const task = async (id: string, folder: string) => {
          await app.evaluate(({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
          }, folder);
          await page.evaluate(async (taskId) => {
            const { shell, engine } = window.olivercode;
            const { path: projectDir } = await shell.pickFolder({});
            if (!projectDir) throw new Error("picker");
            await engine.request({ type: "trust", projectDir, commandId: `trust-${taskId}` });
            await engine.request({
              type: "create",
              taskId,
              agentId: "test",
              text: "检查进程退出",
              projectDir,
              commandId: `create-${taskId}`,
            });
          }, id);
          await live(id);
        };
        const terminal = async (id: string) => {
          const cmd = [process.execPath, helper, root, id, "root"]
            .map((item) => `'${item.replaceAll("'", "''")}'`)
            .join(" ");
          await page.evaluate(
            async ({ terminalId, projectDir, command }) => {
              await window.olivercode.terminal.create({
                terminalId,
                projectDir,
                cols: 110,
                rows: 25,
                command,
              });
            },
            { terminalId: id, projectDir: project, command: `& ${cmd}` },
          );
          await live(id);
        };
        const closeTerminal = (terminalId: string) =>
          page.evaluate((id) => window.olivercode.terminal.close({ terminalId: id }), terminalId);
        const stop = (taskId: string) =>
          page.evaluate(
            (id) =>
              window.olivercode.engine.request({
                type: "stop",
                taskId: id,
                commandId: `stop-${id}`,
              }),
            taskId,
          );
        try {
          await live("other");
          await task("A", project);
          if (action === "parallel") {
            const folder = join(root, "第二个项目");
            await mkdir(folder);
            await task("B", folder);
            await terminal("T");
            await terminal("U");
            await stop("A");
            await gone("A");
            await live("B");
            await live("T");
            await closeTerminal("T");
            await gone("T");
            await live("U");
            await live("B");
            await stop("B");
            await closeTerminal("U");
            await gone("B");
            await gone("U");
          } else if (action === "terminal") {
            await terminal("T");
            await closeTerminal("T");
            await gone("T");
            await live("A");
            await stop("A");
          } else if (action === "stop") await stop("A");
          else if (action === "root-exit") await writeFile(marker("A-exit"), "");
          else if (action === "quit") {
            await app.evaluate(({ app }) => app.quit());
            await page
              .getByRole("dialog", { name: "退出 OliverCode？" })
              .getByRole("button", { name: "退出" })
              .click();
            await expect
              .poll(() => app.evaluate(() => Reflect.get(globalThis, "stopped")))
              .toBe(true);
            await app.close();
            forget();
          } else {
            await terminal("T");
            if (action === "kill-app") {
              // Playwright launches through cmd.exe on Windows. The wrapper's
              // PID is not the Electron main process observed by the worker.
              const main = await app.evaluate(() => process.pid);
              console.log(
                "OC-owner",
                "Playwright",
                app.process().pid,
                "main",
                main,
                "engine",
                engine,
              );
              expect(process.kill(main, "SIGKILL")).toBe(true);
              forget();
              await expect.poll(() => processState(main)).toBe("gone");
            } else await app.evaluate((_, pid) => process.kill(pid, "SIGKILL"), engine as number);
            await gone("T");
            await expect.poll(() => processState(engine as number)).toBe("gone");
          }
          await gone("A");
          await live("other");
        } finally {
          await writeFile(marker("end"), "");
          await expect.poll(() => external.exitCode).toBe(0);
        }
      });
    }
  });
}
