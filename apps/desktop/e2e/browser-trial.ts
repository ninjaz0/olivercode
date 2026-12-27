// Disposable CI copy only. Use the packaged app, its worker, launcher and ConPTY.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as tcp, connect } from "node:net";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { _electron, expect } from "@playwright/test";
import { childEnvironment } from "../src/config.ts";
import { processState } from "../../../packages/engine/test/process-state.ts";
import assert from "node:assert/strict";

const root = process.argv[2]!;
const f = (s: string) => join(root, s);
const cfg = JSON.parse(readFileSync(f("config.json"), "utf8"));
const { action, mode, dir, probe, system, browser } = cfg;
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw Error("hosted only");
const helper = join(import.meta.dirname, "browser-open.cjs");
const project = f("项目");
const id = "browser";
const prefix = mode + "/" + action;
const log = (...a: unknown[]) => console.log("OC", prefix, ...a);
const beats = new Map();
const server = createServer((req, res) => {
  const q = req.url!.slice(1);
  if (q === "one" || q === "two" || q === "outside") {
    log("hit", q);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      "<title>OC Local Browser " +
        q +
        '</title><script>function ping(){fetch("/beat-' +
        q +
        '",{cache:"no-store"})} ping();setInterval(ping,200)</script>OC localhost ' +
        q,
    );
  } else if (q.startsWith("beat-")) {
    beats.set(q.slice(5), Date.now());
    res.writeHead(204);
    res.end();
  } else {
    res.writeHead(404);
    res.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const control = "http://127.0.0.1:" + server.address().port;
writeFileSync(f("config.json"), JSON.stringify({ ...cfg, control }));
const read = (k: string) => {
  try {
    return JSON.parse(readFileSync(f(k), "utf8"));
  } catch {
    return undefined;
  }
};
const until = async (reason: string, check: () => unknown, ms = 14700) => {
  const limit = Date.now() + ms;
  do {
    if (read("error")) throw Error(read("error"));
    if (await check()) return;
    await delay(100);
  } while (Date.now() < limit);
  throw Error(reason + " missing. Beats=" + [...beats.keys()].join(","));
};
const sample = () =>
  spawnSync(probe, [], { encoding: "utf8", windowsHide: true, timeout: 4000 }).stdout?.trim();
const summary = (s: string) =>
  s
    ?.split(/\r?\n/)
    .filter((x) => !x.includes("window=0 interactive=0"))
    .slice(0, 12)
    .join(" ");
const snap = async () => {
  writeFileSync(f("probe"), "");
  await until("membership", () => !existsSync(f("probe")));
  const data = read("members");
  log("in-job", summary(data));
  return data;
};
const visible = (s: string) =>
  [...(s ?? "").matchAll(/(?:edge|chrome|firefox) (\d+) \d+ window=1 interactive=1/g)].map((m) =>
    Number(m[1]),
  );
const manual = !["headless", "profile", "automation"].includes(mode);
const login = action.startsWith("login");
const task = action === "stop" || action === "root";
let app,
  ended = false;
try {
  log("initial", summary(sample()));
  if (action === "existing") {
    spawnSync(join(system, "cmd.exe"), ["/d", "/c", "start", control + "/outside"], {
      windowsHide: true,
      timeout: 6000,
      stdio: "ignore",
    });
    await until("outside", () => beats.has("outside"));
  }
  app = await _electron.launch({
    executablePath: join(dir, "OliverCode.exe"),
    cwd: root,
    args: ["--user-data-dir=" + f("Chromium"), "--use-mock-keychain", "--password-store=basic"],
    env: {
      ...childEnvironment(root),
      APPDATA: f("AppData/Roaming"),
      LOCALAPPDATA: f("AppData/Local"),
      PATH: system,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const main = await app.evaluate(({ app, dialog, Notification }, project) => {
    Notification.isSupported = () => false;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    app.once("will-quit", (e) => {
      e.preventDefault();
      globalThis.testStopped = true;
    });
    return app.isPackaged ? process.pid : 0;
  }, project);
  assert.ok(main > 1);
  await expect(page.getByRole("banner").getByText("模拟", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole("button", { name: "开始", exact: true }).click();
  const engine = await app.evaluate(
    ({ app }) => app.getAppMetrics().find((m) => m.name === "OliverCode Engine")?.pid,
  );
  assert.ok(engine > 1);
  const command =
    "& " +
    [process.execPath, helper, root].map((x) => "'" + x.replaceAll("'", "''") + "'").join(" ");
  const loginId = await page.evaluate(
    async ({ id, task, command }) => {
      const { shell, engine, terminal } = window.olivercode;
      const { path: projectDir } = await shell.pickFolder({});
      await engine.request({ type: "trust", projectDir, commandId: "trust" });
      if (task)
        await engine.request({
          type: "create",
          taskId: id,
          agentId: "test",
          projectDir,
          commandId: "create",
          text: "浏览器本地验收",
        });
      else
        return (await terminal.create({ terminalId: id, cols: 125, rows: 30, projectDir, command }))
          .loginAgentId;
    },
    { id, task, command },
  );
  if (login) assert.equal(loginId, "test");
  await until("dev server", () => read("ready"));
  const { port, pid, fake } = read("ready");
  const sock = connect(port, "127.0.0.1");
  await once(sock, "connect");
  sock.destroy();
  await until("first page", () => beats.has("one"), 25000).catch(async (e) => {
    log("open result", JSON.stringify(read("opened")));
    await snap();
    throw e;
  });
  if (manual) {
    writeFileSync(f("another"), "");
    await until("second tab", () => beats.has("two"));
  }
  await delay(700);
  const before = await snap();
  const pids = visible(before);
  const browsers = [...before.matchAll(/(?:edge|chrome|firefox) (\d+) /g)].map((m) => Number(m[1]));
  // Some browsers hand over to a process outside our job. Then there is nothing to keep.
  if (manual && !pids.length) log("browser started outside the job");
  if (!manual) assert.ok(browsers.length, "missing automation");
  if (mode === "automation" || mode === "profile") assert.match(before, /window=1 interactive=0/);
  for (const entry of fake) assert.equal(processState(entry), "running");
  const start = Date.now();
  const quit = async () => {
    await app.evaluate(({ app }) => app.quit());
    await until("quit", () => app.evaluate(() => !!globalThis.testStopped));
    await app.close();
    ended = true;
  };
  if (action === "quit") await quit();
  else if (action === "engine")
    await app.evaluate((_, pid) => process.kill(pid, "SIGKILL"), engine);
  else if (action === "main") {
    process.kill(main, "SIGKILL");
    ended = true;
  } else if (action === "stop")
    await page.evaluate(
      (id) => window.olivercode.engine.request({ type: "stop", taskId: id, commandId: "stop" }),
      id,
    );
  else if (action === "root" || action === "login-exit") writeFileSync(f("exit"), "");
  else if (action !== "login-timeout")
    await page.evaluate((terminalId) => window.olivercode.terminal.close({ terminalId }), id);
  await until(
    "shutdown",
    () => [pid, ...fake].every((p) => processState(p) === "gone"),
    action === "login-timeout" ? 610000 : 6500,
  );
  const elapsed = Date.now() - start;
  const check = tcp().listen(port, "127.0.0.1");
  await once(check, "listening");
  check.close();
  if (action === "engine" || action === "main")
    await until("owner", () => processState(engine) === "gone");
  const after = Date.now() + 500;
  const keys = action === "existing" ? ["one", "two", "outside"] : ["one", "two"];
  if (manual) await until("post-stop pages", () => keys.every((k) => beats.get(k) > after), 8400);
  else await until("automation teardown", () => browsers.every((p) => processState(p) === "gone"));
  if (action === "login-timeout") assert.ok(elapsed > 550000);
  const outer = sample();
  if (manual) for (const old of pids) assert.ok(visible(outer).includes(old), "window owner lost");
  log(
    "PASS",
    "port=" + port,
    "released",
    "impostors=gone",
    "stopMs=" + elapsed,
    "pid=" + pids.join(","),
    "beats=" + [...beats.keys()].filter((k) => beats.get(k) > after).join(","),
    "after",
    summary(outer),
  );
  if (!ended) await quit();
} catch (error) {
  log("FAIL", String(error).split("\n")[0].slice(0, 200), "after", summary(sample()));
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  server.close();
  if (app && !ended) {
    await app
      .evaluate(({ powerMonitor }) => powerMonitor.emit("shutdown", { preventDefault() {} }))
      .catch(() => {});
    await delay(850);
    await app.close().catch(() => {});
  }
}
