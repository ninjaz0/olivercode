import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { type CommandLocation, folderArgument, terminalCommand } from "../src/terminal-command.ts";

async function setup(t: TestContext): Promise<CommandLocation> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "oc-command-")));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const dataDir = join(home, "app");
  await mkdir(dataDir);
  return {
    home,
    dataDir,
    platform: "darwin",
    shell: "/bin/zsh",
    paths: [],
    executable: join(home, "Oliver's 测试"),
  };
}

test("命令行只解析明确传来的文件夹参数，按调用者目录解析相对路径", async (t) => {
  const { home } = await setup(t);
  assert.equal(
    folderArgument(["olivercode://prompt?text=--olivercode-folder=a", home], home),
    undefined,
  );
  assert.equal(folderArgument(["--olivercode-folder=./目录 a"], home), join(home, "目录 a"));
  assert.equal(folderArgument([`--olivercode-folder=${home}`], join(home, "sub")), home);
});
test("macOS 安装后实际调用带空格、单引号的脚本，移除时只撤回自己的 PATH 块", {
  skip: process.platform === "win32",
}, async (t) => {
  const o = await setup(t);
  const { home, executable } = o;
  const rc = join(home, ".zshrc");
  const folder = "待整理 '文档 & $test";
  await mkdir(join(home, folder));
  await writeFile(rc, "# 已有内容");
  await writeFile(executable, '#!/bin/sh\nprintf "%s" "$1" > received\n', { mode: 0o700 });
  const cli = terminalCommand(o);
  await cli.change(true);
  await cli.change(true);
  const { path, state } = await cli.status();
  assert.equal(state, "installed");
  assert.match(await readFile(rc, "utf8"), /\.local\/bin/);
  execFileSync(path, [folder], { cwd: home });
  await t.waitFor(async () =>
    assert.equal(
      await readFile(join(home, "received"), "utf8"),
      `--olivercode-folder=${join(home, folder)}`,
    ),
  );
  await appendFile(rc, "\n# 新内容\n");
  await cli.change(false);
  assert.equal(await readFile(rc, "utf8"), "# 已有内容\n# 新内容\n");
  assert.ok(!existsSync(path));
});
test("Linux 已有用户路径不用改启动文件，另存同名文件后不移除", async (t) => {
  const o = await setup(t);
  const cli = terminalCommand({
    ...o,
    platform: "linux",
    shell: "bash",
    paths: [join(o.home, ".local", "bin")],
  });
  await cli.change(true);
  const { path } = await cli.status();
  assert.ok(!existsSync(join(o.home, ".bashrc")));
  await writeFile(path, "mine");
  await assert.rejects(cli.change(false), /command_conflict/);
  await assert.rejects(cli.change(true), /command_conflict/);
  assert.equal(await readFile(path, "utf8"), "mine");
});
test("PATH 中已有命令或安装位置有断开的链接都不覆盖", async (t) => {
  const o = await setup(t);
  const existing = join(o.home, "olivercode");
  await writeFile(existing, "user");
  const cli = terminalCommand({ ...o, paths: [o.home] });
  await assert.rejects(cli.change(true), /command_conflict/);
  assert.equal(await readFile(existing, "utf8"), "user");
  if (process.platform === "win32") return;
  const { path } = await cli.status();
  await mkdir(join(o.home, ".local", "bin"), { recursive: true });
  await symlink(join(o.home, "missing"), path);
  await assert.rejects(terminalCommand(o).change(true), /command_conflict/);
});
test("Windows 用户 PATH 只撤回这次新增的目录，启动器不把文件夹拼进 PowerShell 代码", async (t) => {
  const o = await setup(t);
  for (const added of [false, true]) {
    const changes: boolean[] = [];
    const cli = terminalCommand({
      ...o,
      platform: "win32",
      windowsPath: async (bin, add) => {
        assert.equal(bin, join(o.dataDir, "bin"));
        changes.push(add);
        return added;
      },
    });
    const status = await cli.status();
    assert.equal(status.profile, "PATH");
    assert.match(status.path, /olivercode\.cmd$/);
    await cli.change(true);
    const script = await readFile(status.path, "utf8");
    assert.ok(script.includes("OLIVERCODE_FOLDER=%~f1"));
    assert.ok(!script.split("-Command")[1]?.includes("%~"));
    assert.ok(!script.includes(o.executable));
    await cli.change(false);
    assert.deepEqual(changes, added ? [true, false] : [true]);
    assert.ok(!existsSync(status.path));
  }
});
test("Windows 无法更新 PATH 时回滚安装，不删除其他文件", async (t) => {
  const o = await setup(t);
  const cli = terminalCommand({
    ...o,
    platform: "win32",
    windowsPath: async () => {
      throw Error("denied");
    },
  });
  await assert.rejects(cli.change(true), /denied/);
  assert.equal((await cli.status()).state, "ready");
  assert.ok(!existsSync((await cli.status()).path));
});
