import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { freemem, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { AppSettings, HealthApi, HealthSettings, Task } from "@olivercode/contracts";
import { LocalLog } from "../../../apps/desktop/src/storage.ts";
import { badgeBitmap, mailbox } from "../src/desktop.ts";
import { createHealth } from "../src/index.ts";
import { capacity, macAvailable, pauseReason, pressure, seconds } from "../src/monitor.ts";

test("默认频率、局部覆盖、电量边界和未知状态不误报", () => {
  const config = HealthSettings.parse({});
  assert.equal(seconds(config, true), 30);
  assert.equal(seconds(config, false), 120);
  assert.equal(seconds({ ...config, activeSeconds: 50 }, true), 50);
  assert.equal(seconds({ ...config, activeSeconds: 50 }, false), 120);
  assert.equal(pauseReason(config, { locked: true, battery: false }), "locked");
  assert.equal(pauseReason(config, { locked: false, battery: true }), undefined);
  assert.equal(pauseReason(config, { locked: false, battery: true, level: 20 }), "low");
  assert.equal(pauseReason(config, { locked: false, battery: false, level: 10 }), undefined);
  assert.equal(
    pauseReason({ ...config, pauseBattery: true }, { locked: false, battery: true }),
    "battery",
  );
  assert.equal(pauseReason({ ...config, preset: "off" }, { locked: false, battery: false }), "off");
  assert.deepEqual(pressure({ at: 0 }), []);
  assert.deepEqual(
    pressure({ at: 0, available: 100, memory: 1000, cpu: 89, free: 2 * 1024 ** 3, ioMs: 299 }),
    [],
  );
  assert.deepEqual(
    pressure({ at: 0, available: 90, memory: 1000, cpu: 90, free: 1024, ioMs: 300 }),
    ["memory", "cpu", "disk", "io"],
  );
});
test("Mac 的可用内存算上能随时让出来的缓存，读不到时不乱猜", async () => {
  const gib = 1024 ** 3;
  const report = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    4096.
Pages active:                                262144.
Pages inactive:                              240000.
Pages speculative:                             1000.
Pages throttled:                                  0.
Pages wired down:                            131072.
Pages purgeable:                              16384.
"Translation faults":                    1234567890.
File-backed pages:                           262144.
Anonymous pages:                             278528.
Pages stored in compressor:                  400000.
Pages occupied by compressor:                131072.
`;
  assert.equal(macAvailable(report, 16 * gib), 8 * gib);
  assert.equal(macAvailable(report, 4 * gib), undefined);
  assert.equal(macAvailable("", 16 * gib), undefined);
  assert.equal(macAvailable(report.replace("wired", "other"), 16 * gib), undefined);
  if (process.platform === "darwin") {
    const { available, memory } = await capacity(true);
    assert.ok(available < memory && available > freemem() / 2);
    assert.notEqual(available, freemem());
  }
});
test("锁屏、低电、关闭时停止定时器，手动刷新共享采样，停止前核对仍是这轮", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const config = AppSettings.parse({});
  const owned = [{ taskId: "t", turnId: "new", pid: 123 }];
  const stopped: string[] = [];
  let samples = 0;
  const service = createHealth({
    file: "test",
    worker: "unused",
    searchSql: "",
    executable: process.execPath,
    settings: () => config,
    tasks: [],
    pruned() {},
    owned: () => owned,
    async stop(id) {
      stopped.push(id);
    },
    async sample() {
      samples++;
      return { at: Date.now(), warnings: [] };
    },
  });
  t.after(() => service.close());
  const api = service.handlers;
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  await advance(119999);
  assert.equal(samples, 0);
  await advance(1);
  assert.equal(samples, 1);
  service.power({ locked: true, battery: false });
  await advance(365000);
  assert.equal(samples, 1);
  service.power({ locked: false, battery: true });
  await api.battery({ level: 5 });
  await advance(300000);
  assert.equal(samples, 1);
  await api.battery({ level: 90 });
  service.observe(
    "t",
    Task.parse({
      taskId: "t",
      turnId: "new",
      state: "running",
      agentId: "test",
      workDir: "dir",
      projectDir: "dir",
      quota: { kind: "unknown" },
      title: "demo",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  await advance(30000);
  assert.equal(samples, 2);
  config.health.preset = "off";
  service.refresh();
  await advance(300000);
  assert.equal(samples, 2);
  await Promise.all([api.check({}), api.check({})]);
  assert.equal(samples, 3);
  assert.equal(
    HealthApi.methods.stop.input.safeParse({ taskId: "t", turnId: "new", pid: 123 }).success,
    false,
  );
  await assert.rejects(api.stop({ taskId: "t", turnId: "old" }), /task_changed/);
  await api.stop({ taskId: "t", turnId: "new" });
  owned.length = 0;
  await assert.rejects(api.stop({ taskId: "t", turnId: "new" }), /task_changed/);
  assert.deepEqual(stopped, ["t"]);
});
test("复制单个邮箱，去掉主题，拒绝多个收件人、换行和损坏转义，角标显示不同数字", () => {
  assert.equal(
    mailbox("mailto:help%2Bdev%40example.org?subject=Hi&body=private"),
    "help+dev@example.org",
  );
  assert.equal(mailbox("", "  x@a.cn "), "x@a.cn");
  for (const link of [
    "mailto:x@a.cn,z@b.cn",
    "mailto:x@a.cn%0D%0ABcc:foo@bad",
    "mailto:a%xx@a.cn",
    "https://x@a.cn",
    "mailto:?subject=foo@a.cn",
  ])
    assert.equal(mailbox(link), undefined);
  assert.equal(badgeBitmap(1).length, 4096);
  assert.notDeepEqual(badgeBitmap(24), badgeBitmap(25));
});
test("运行记录按选定 UTC 日数保留，缩短后仍保留当天", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-logs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const logger = new LocalLog(root, 90);
  const today = Date.now();
  await logger.write("start", today - 14 * 86400000);
  await logger.write("stop", today - 86400000);
  await logger.write("start", today);
  assert.equal((await readdir(join(root, "logs"))).length, 3);
  logger.retain(7);
  await logger.write("engine_ready", today);
  assert.equal((await readdir(join(root, "logs"))).length, 2);
  logger.retain(1);
  await logger.write("stop", today);
  assert.equal((await readdir(join(root, "logs"))).length, 1);
});
