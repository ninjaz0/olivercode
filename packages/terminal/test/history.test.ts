import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TerminalInfo } from "@olivercode/contracts";
import { History, lifetime } from "../src/history.ts";

test("记录逐任务开启，重开只读，跨分块脱敏，超期、删任务、关闭开关立即清掉", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc-history-"));
  const tasks = new Map([["a", { workDir: "demo" }]]);
  const info: TerminalInfo = {
    terminalId: "tab",
    taskId: "a",
    projectDir: "demo",
    instance: "1",
    urls: [],
    startedAt: 1,
    title: "example",
    running: true,
  };
  let records = new History(dir, tasks);
  t.after(async () => {
    records.close();
    await rm(dir, { recursive: true, force: true });
  });
  const read = () => records.read("a", "demo");
  records.append(info, "before\n");
  assert.deepEqual(read(), { enabled: false, text: "" });
  assert.deepEqual(await readdir(dir), []);
  records.set("a", "demo", true);
  records.append({ ...info, loginAgentId: "test" }, "login\n");
  records.append({ ...info, taskId: "b" }, "other\n");
  records.append(info, "\x1b[31m中文\x1b[0m\r\ntok");
  records.append(info, "en=hidden\n");
  records.append(info, "-----BEGIN PRIVATE KEY-----\nhidden\n-----END ");
  records.append(info, "PRIVATE KEY-----\n可见\n");
  records.close();
  records = new History(dir, tasks);
  assert.match(read().text, /^中文\n［已略去/);
  assert.doesNotMatch(read().text, /login|before|other|hidden|PRIVATE KEY/);
  assert.match(read().text, /可见/);
  assert.ok(!read().text.includes("\x1b"));
  records.append(info, "新行\n".repeat(60000));
  assert.ok(Buffer.byteLength(read().text) <= 256 * 1024);
  assert.ok(read().text.endsWith("新行\n"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + lifetime + 1000 });
  assert.equal(read().text, "");
  records.append(info, "discard\n");
  records.set("a", "demo", false);
  assert.equal(read().enabled, false);
  records.set("a", "demo", true);
  assert.equal(read().text, "");
  records.append(info, "discard\n");
  records.close();
  records = new History(dir, new Map());
  assert.equal(read().enabled, false);
  records.set("a", "demo", true);
  assert.equal(read().text, "");
  records.append(info, "pending\n");
  records.remove("a");
  records.append(info, "late\n");
  assert.equal(read().enabled, false);
});
