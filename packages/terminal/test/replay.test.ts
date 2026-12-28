import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TerminalApi } from "@olivercode/contracts";
import { createTerminals } from "../src/index.ts";
import { OutputFilter, Replay } from "../src/output.ts";
import { availableShells } from "../src/shells.ts";

test("断点以完整片段为界，支持合块、中文、裁剪与序号回绕", () => {
  const replay = new Replay();
  const filter = new OutputFilter();
  assert.equal(filter.push("\x1b[999999999S\x1b[500000P正常"), "正常");
  replay.append(filter.push("中文\ud83d"));
  replay.append(filter.push("\ude80\x1b]52;c;test"));
  replay.append(filter.push("\x07后面"));
  assert.deepEqual(replay.since(0), { seq: 3, data: "中文🚀后面" });
  assert.deepEqual(replay.since(1), { seq: 3, data: "🚀后面" });
  assert.deepEqual(replay.since(3), { seq: 3, data: "" });
  assert.equal(replay.since(4), undefined);
  replay.append("行\n".repeat(5100));
  assert.equal(replay.since(3), undefined);
  for (let n = 0; n < 4200; n++) replay.append("长");
  assert.equal(replay.since(4), undefined);
  assert.equal(replay.since(4201)?.data, "长长长");
  assert.equal(replay.since(4204)?.data, "");
});

test("只能选择已安装的命令程序，旧进程的输入、尺寸与关闭不会作用于新进程", async (t) => {
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "终端 空格-")));
  const env = { HOME: projectDir, USERPROFILE: projectDir, SystemRoot: process.env.SystemRoot };
  const service = createTerminals({
    isTrusted: (dir) => dir === projectDir,
    demo: true,
    shell: { file: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], env },
  });
  t.after(async () => {
    await service.close();
    await rm(projectDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const api = service.handlers;
  const args = { projectDir, terminalId: "demo", cols: 90, rows: 20 };
  assert.equal(
    TerminalApi.methods.create.input.safeParse({ ...args, args: ["-c"] }).success,
    false,
  );
  assert.equal(
    TerminalApi.methods.create.input.safeParse({ ...args, shellId: "/bin/sh" }).success,
    false,
  );
  const shells = await availableShells(env, true);
  assert.deepEqual((await api.shells({})).shells, [...shells.keys()]);
  assert.ok(shells.size);
  assert.ok(!shells.has("wsl"));
  await assert.rejects(api.create({ ...args, shellId: "wsl" }), /invalid_shell/);
  const old = await api.create(args);
  const key = { terminalId: args.terminalId, instance: old.instance };
  assert.ok(key.instance);
  const snapshot = await api.replay(key);
  assert.equal(snapshot.kind, "snapshot");
  assert.equal((await api.replay({ ...key, after: snapshot.seq })).kind, "delta");
  await api.close(key);
  const next = await api.create(args);
  assert.notEqual(next.instance, key.instance);
  assert.equal((await api.replay({ ...key, after: 0 })).kind, "replaced");
  await assert.rejects(api.input({ ...key, data: "test" }), /terminal_replaced/);
  await assert.rejects(api.resize({ ...args, ...key }), /terminal_replaced/);
  await assert.rejects(api.close(key), /terminal_replaced/);
  assert.equal((await api.list({})).terminals[0]?.running, true);
});
