import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AppSettings } from "@olivercode/contracts";
import { openWorker } from "../src/owner.ts";
import { serviceEnvironment, serviceManager } from "../src/service.ts";

for (const platform of ["win32", "darwin", "linux"] as const) {
  test(`${platform} 预览后安装、修复、重启、停止、移除和保留资料卸载，只调用假的系统工具`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "oc-服务-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const calls: string[][] = [];
    let running = false;
    let paused = false;
    const transitions: boolean[] = [];
    const manager = serviceManager(
      {
        root,
        platform,
        available: true,
        executable: join(root, "中文 A&B 100%", "OliverCode"),
        uid: 42,
        home: root,
        async transition(restart, change) {
          transitions.push(restart);
          await change();
          running = restart;
        },
      },
      async () => running,
      async (name, args) => {
        calls.push([name, ...args]);
        if (name === "whoami") return '"User","S-1-5-21-100"';
        if (name === "schtasks") {
          if (args.includes("/Disable")) paused = true;
          if (args.includes("/Enable")) paused = false;
          if (args.includes("/Query")) return `<Settings><Enabled>${!paused}</Enabled></Settings>`;
        }
        return "";
      },
    );
    const original = join(root, "engine.sqlite");
    await writeFile(original, "example");
    const plan = await manager.plan({ action: "install" });
    assert.equal(calls.length, 0);
    assert.match(plan.steps.join(" "), /当前用户/);
    const status = await manager.apply(plan);
    assert.equal(status.installed, true);
    await assert.rejects(manager.apply(plan), /expired/);
    const file = await readFile(status.location, platform === "win32" ? "utf16le" : "utf8");
    assert.match(file, /--olivercode-background/);
    if (platform === "win32") {
      assert.match(file, /InteractiveToken/);
      assert.match(file, /IgnoreNew/);
      assert.match(file, /PT5M/);
      assert.match(file, /S-1-5-21-100/);
    } else if (platform === "darwin") assert.match(file, /A&amp;B/);
    else assert.match(file, /100%%/);
    const stale = await manager.plan({ action: "repair" });
    running = true;
    await assert.rejects(manager.apply(stale), /expired/);
    for (const action of ["repair", "restart", "stop", "restart", "remove"] as const) {
      const changed = await manager.apply(await manager.plan({ action }));
      if (action === "stop") assert.equal(changed.paused, platform === "win32");
      if (action === "restart") assert.ok(changed.running && !changed.paused);
      if (action === "remove") assert.ok(!changed.running && !changed.installed);
    }
    assert.deepEqual(transitions, [true, false, true, false]);
    assert.ok(
      calls.some(
        ([name]) =>
          name === { win32: "schtasks", darwin: "launchctl", linux: "systemctl" }[platform],
      ),
    );
    await writeFile(join(root, "service.env"), "LANG=zh_CN.UTF-8\n");
    assert.deepEqual(await serviceEnvironment(root), { LANG: "zh_CN.UTF-8" });
    await writeFile(join(root, "service.env"), "NODE_OPTIONS=other");
    await assert.rejects(serviceEnvironment(root), /environment/);
    running = false;
    await manager.apply(await manager.plan({ action: "uninstall" }));
    assert.deepEqual(await serviceEnvironment(root), {});
    assert.equal(await readFile(original, "utf8"), "example");
  });
}
test("登录服务和窗口共享同一引擎，断开后重连不重新开始任务，服务关闭才释放所有权", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "oc-owner-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }));
  const config = {
    dataDir,
    ai: { mode: "simulation" as const },
    gitPath: "/git",
    builtinDir: "/tools",
    adapter: { id: "test" as const, executable: "/fake", script: "/fake" },
  };
  let launches = 0,
    closed = 0;
  const settings = AppSettings.parse({});
  const start = (background: boolean, mode: "auto" | "attach" | "own" = "auto") => {
    const instance = openWorker(
      config,
      background,
      () => {
        launches++;
        return {
          ready: Promise.resolve({ type: "ready" as const, settings, tasks: [], seq: 0 }),
          setNetwork() {},
          power() {},
          async call({ service, input }) {
            if (service === "settings") return settings;
            return (input as { type: string }).type === "events"
              ? { type: "events", events: [], resetRequired: false, latestSeq: 1 }
              : { type: "tasks", tasks: [] };
          },
          async close() {
            closed++;
          },
        };
      },
      () => {},
      () => {},
      mode,
    );
    cleanup.defer(instance.close);
    return instance;
  };
  const host = start(true);
  await host.ready;
  const other = start(true);
  await assert.rejects(other.ready, /engine_in_use/);
  await other.close();
  for (let i = 0; i < 2; i++) {
    const desktop = start(false);
    assert.equal((await desktop.ready).seq, 1);
    assert.equal(desktop.attached, true);
    await desktop.close();
  }
  assert.equal(launches, 1);
  assert.equal(closed, 0);
  await host.close();
  assert.equal(closed, 1);
  const desktop = start(false, "own");
  await desktop.ready;
  assert.equal(desktop.attached, false);
  await desktop.close();
  assert.equal(launches, 2);
  const reconnecting = start(false, "attach");
  const replacement = start(true);
  await replacement.ready;
  await reconnecting.ready;
  assert.equal(reconnecting.attached, true);
  assert.equal(launches, 3);
  await reconnecting.close();
  await replacement.close();
});
