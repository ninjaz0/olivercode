import assert from "node:assert/strict";
import { realpath, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { getLogin } from "../src/index.ts";
import { fixture, put } from "./fixture.ts";

for (const platform of ["darwin", "win32"] as const) {
  test(`only ready, enabled builtins expose fixed login commands on ${platform}`, async (t) => {
    const { bin, start, options, dataDir, homeDir, task } = await fixture(t);
    const win = platform === "win32";
    const expected = [
      ["codex", "codex", undefined],
      ["claude", "claude", ["auth", "login", "--claudeai"]],
      ["anti", "agy", ["login"]],
      ["buddy", "codebuddy", []],
      ["trae", "traecli", ["login"]],
    ] as const;
    const program = (name: string) =>
      join(bin, name + (win ? (name === "agy" ? ".exe" : ".cmd") : ""));
    options.system.platform = platform;
    options.system.path = [task, bin].join(win ? ";" : delimiter);
    options.loginEnv = {
      HTTPS_PROXY: "https://proxy.invalid",
      XDG_CONFIG_HOME: join(homeDir, "xdg"),
    };
    options.run = async ({ command, args }) => {
      assert.deepEqual(args, ["--version"]);
      return { exitCode: 0, stdout: command === program("codex") ? "0.180.0" : "2.1.327" };
    };
    for (const [, name] of expected) await put(program(name), "fake");
    const service = start();
    const { agents } = await service.handlers.status({});
    for (const [agentId, name, args] of expected) {
      assert.equal(agents.find((a) => a.agentId === agentId)?.terminalLogin, !!args);
      const cmd = await getLogin(service, agentId);
      if (!args) {
        assert.equal(cmd, undefined);
        continue;
      }
      assert.ok(cmd);
      assert.equal(cmd.file, program(name));
      assert.deepEqual(cmd.args, args);
      assert.equal(cmd.cwdParent, await realpath(dataDir));
      assert.equal(cmd.env.HOME, homeDir);
      assert.equal(cmd.env.HTTPS_PROXY, "https://proxy.invalid");
      assert.equal(cmd.env.XDG_CONFIG_HOME, join(homeDir, "xdg"));
      assert.equal(cmd.env.PATH, bin);
      assert.equal(cmd.env.NoDefaultCurrentDirectoryInExePath, win ? "1" : undefined);
    }
    const info = await service.handlers.configure({
      agentId: "claude",
      args: ["--acp"],
      env: { CUSTOM: "local-only" },
    });
    assert.equal(info.terminalLogin, true);
    assert.ok(!JSON.stringify(info).includes("local-only"));
    const current = await getLogin(service, "claude");
    assert.deepEqual(current?.args, ["auth", "login", "--claudeai"]);
    assert.equal(current?.env.CUSTOM, "local-only");
    const custom = await service.handlers.addCustom({
      name: "other",
      command: program("claude"),
      args: [],
      env: {},
    });
    assert.equal(custom.terminalLogin, false);
    assert.equal(await getLogin(service, custom.agentId), undefined);
    assert.equal(await getLogin(service, "anything"), undefined);
    const disabled = await service.handlers.configure({ agentId: "claude", enabled: false });
    assert.equal(disabled.terminalLogin, false);
    assert.equal(await getLogin(service, "claude"), undefined);
    await rm(program("traecli"));
    assert.equal(await getLogin(service, "trae"), undefined);
    options.system.projectDirs = () => [bin];
    assert.equal(await getLogin(service, "anti"), undefined);
    options.system.projectDirs = () => [dataDir];
    await assert.rejects(getLogin(service, "buddy"), /unsafe_path/);
  });
}
test("missing, broken and old programs have no terminal sign-in", async (t) => {
  const { options, start, bin } = await fixture(t);
  await put(join(bin, "claude"), "fake");
  await put(join(bin, "agy"), "fake");
  options.run = async ({ command }) => ({
    exitCode: command.endsWith("agy") ? 1 : 0,
    stdout: "2.1.326",
  });
  const service = start();
  const { agents } = await service.handlers.status({});
  assert.deepEqual(
    agents.map((a) => a.state),
    ["missing", "outdated", "broken", "missing", "missing"],
  );
  for (const agent of agents) {
    assert.equal(agent.terminalLogin, false);
    assert.equal(await getLogin(service, agent.agentId), undefined);
  }
});
