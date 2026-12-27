import assert from "node:assert/strict";
import { readFile, stat, symlink } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { SetupApi } from "@olivercode/contracts";
import { getLaunches, runProgram } from "../src/index.ts";
import { fixture, put } from "./fixture.ts";

test("only --version runs, outside projects, relative PATH entries and aliases of task folders", async (t) => {
  const { root, homeDir, dataDir, bin, task, start, options, adapters } = await fixture(t);
  await put(join(task, "codex"), "hostile");
  await put(join(task, "claude"), "hostile");
  const alias = join(root, "alias");
  await symlink(task, alias, "junction");
  const blocked = join(root, "node_modules", ".bin");
  await put(join(blocked, "agy"), "hostile");
  const local = await put(join(homeDir, ".local", "bin", "codex"), "ok");
  const good = await put(join(bin, "claude"), "ok");
  await put(join(bin, "codex"), "shadow");
  const link = join(bin, "tools");
  await symlink(task, link, "junction");
  options.system.path = [".", "", task, alias, blocked, link, bin].join(delimiter);
  const calls: string[] = [];
  options.run = async ({ command, args, cwd, path }) => {
    assert.deepEqual(args, ["--version"]);
    assert.equal(cwd, dataDir);
    assert.equal(path.includes(task), false);
    calls.push(command);
    return {
      exitCode: 0,
      stdout: command === local ? "codex-cli 0.166.0\r\n" : "2.1.326 (Claude Code)",
    };
  };
  const service = start();
  const api = service.handlers;
  const { agents } = await api.status({});
  assert.deepEqual(calls.sort(), [local, good].sort());
  assert.deepEqual(
    agents.map((a) => a.state),
    ["ready", "outdated", "missing", "missing", "missing"],
  );
  await api.status({});
  assert.equal(calls.length, 2);
  const launches = await getLaunches(service, adapters);
  assert.equal(launches.length, 1);
  assert.equal(launches[0]?.env?.CODEX_PATH, local);
  assert.equal(launches[0]?.adapterVersion, "2.18.0");
  assert.equal(
    (await api.configure({ agentId: "codex", path: join(task, "codex") })).state,
    "missing",
  );
  assert.equal((await api.configure({ agentId: "codex", path: null })).path, local);
  await assert.rejects(api.configure({ agentId: "codex", path: "../codex" }), {
    code: "invalid_path",
  });
  assert.equal(calls.includes(join(task, "codex")), false);
  options.system.projectDirs = () => [task, homeDir];
  assert.deepEqual(await getLaunches(service, adapters), []);
});

test("Windows npm, WinGet, native and quoted PATH locations and safe batch arguments", async (t) => {
  const { options, homeDir, bin, start, adapters } = await fixture(t);
  options.system.platform = "win32";
  options.system.path = `.;"${bin}";`;
  const npm = await put(join(homeDir, "AppData", "Roaming", "npm", "codex.cmd"), "fake");
  const winget = await put(
    join(homeDir, "AppData", "Local", "Microsoft", "WinGet", "Links", "claude.exe"),
    "fake",
  );
  const agy = await put(join(homeDir, "AppData", "Local", "agy", "bin", "agy.exe"), "fake");
  await put(join(bin, "codebuddy.exe"), "fake");
  await put(join(bin, "traecli.cmd"), "fake");
  options.run = async ({ command, args }) => {
    assert.deepEqual(args, ["--version"]);
    return {
      exitCode: 0,
      stdout:
        command === npm
          ? "codex 0.170.2"
          : command === winget
            ? "2.1.327 (Claude Code)"
            : "v1.1.1\n",
    };
  };
  const setup = start();
  const api = setup.handlers;
  const launches = await getLaunches(setup, adapters);
  assert.deepEqual(
    launches.map((a) => a.args),
    [[], [], ["acp"], ["--acp"], ["acp", "serve"]],
  );
  assert.equal(launches[0]?.env?.CODEX_PATH, npm);
  assert.equal(launches[1]?.env?.CLAUDE_CODE_EXECUTABLE, winget);
  assert.equal(launches[2]?.command, agy);
  assert.equal(launches[4]?.env?.NoDefaultCurrentDirectoryInExePath, "1");
  const official = await put(
    join(homeDir, "AppData", "Local", "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
    "fake",
  );
  assert.equal((await api.refresh({})).agents[0]?.path, official);
  for (const unsafe of ["%PATH%", "a\nb", "a\rb", "\0"])
    await assert.rejects(api.configure({ agentId: "trae", args: [unsafe] }), {
      code: "invalid_argument",
    });
  const args = ['"a b"', "a&b", "结束\\"];
  await api.configure({ agentId: "trae", args });
  assert.deepEqual((await getLaunches(setup, adapters)).at(-1)?.args, args);
  await assert.rejects(getLaunches(setup, { ...adapters, codex: "codex-acp" }), {
    code: "invalid_adapter",
  });
});

test("a temporary executable runs through the native launcher with a literal version argument", async (t) => {
  const { options, bin, start } = await fixture(t);
  const win = process.platform === "win32";
  if (win) options.system.platform = "win32";
  await put(
    join(bin, win ? "codex.cmd" : "codex"),
    win
      ? '@echo off\r\nif "%~1"=="--version" echo codex 0.170.0\r\n'
      : '#!/bin/sh\n[ "$1" = "--version" ] && echo "codex 0.170.0"\n',
  );
  options.run = runProgram;
  assert.equal((await start().handlers.status({})).agents[0]?.version, "0.170.0");
});

test("timeouts, pre-releases, invalid output and failed probes do not create launches", async (t) => {
  const { options, start, bin, adapters } = await fixture(t);
  for (const file of ["codex", "claude", "agy", "traecli"]) await put(join(bin, file), "fake");
  options.probeTimeoutMs = 20;
  options.run = async ({ command, signal }) => {
    if (command.endsWith("codex")) return { exitCode: 0, stdout: "0.166.0-alpha.1" };
    if (command.endsWith("claude")) return { exitCode: 0, stdout: "invalid" };
    if (command.endsWith("agy")) throw new Error("sensitive");
    return new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 500);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  };
  const service = start();
  const status = await service.handlers.status({});
  assert.deepEqual(
    status.agents.map((a) => a.state),
    ["outdated", "broken", "broken", "missing", "broken"],
  );
  assert.deepEqual(await getLaunches(service, adapters), []);
  assert.equal(JSON.stringify(status).includes("sensitive"), false);
});

test("custom program values are local only, serialized updates survive restart, removal and disabling work", async (t) => {
  const { options, start, bin, dataDir, adapters } = await fixture(t);
  const secret = "fixture-sentinel-never-echo";
  const file = await put(join(bin, "sample"), "fake");
  options.run = async (request) => {
    assert.equal(JSON.stringify(request).includes(secret), false);
    return { exitCode: 0, stdout: `1.0.3-${secret}\n` };
  };
  const setup = start();
  const events: unknown[] = [];
  setup.subscribe((event) => events.push(SetupApi.events.parse(event)));
  const api = setup.handlers;
  const agent = await api.addCustom({
    name: "样例",
    command: "sample",
    args: ["start", "a b"],
    env: { PRIVATE: secret },
  });
  const { agentId } = agent;
  assert.equal(agent.path, file);
  await Promise.all([
    api.configure({ agentId, env: { OTHER: "test" } }),
    api.configure({ agentId, args: ["acp"] }),
  ]);
  const response = await api.refresh({});
  assert.equal(JSON.stringify([agent, events, response]).includes(secret), false);
  assert.deepEqual(response.agents.at(-1)?.envNames, ["PRIVATE", "OTHER"]);
  if (process.platform !== "win32")
    assert.equal((await stat(join(dataDir, "programs.json"))).mode & 0o777, 0o600);
  await setup.close();
  const next = start();
  const [launch] = await getLaunches(next, adapters);
  assert.deepEqual(launch?.env, { PRIVATE: secret, OTHER: "test" });
  assert.deepEqual(launch?.args, ["acp"]);
  await next.handlers.configure({ agentId, enabled: false, env: { PRIVATE: null } });
  assert.deepEqual(await getLaunches(next, adapters), []);
  assert.equal((await readFile(join(dataDir, "programs.json"), "utf8")).includes(secret), false);
  await assert.rejects(next.handlers.configure({ agentId, env: { "a=b": secret } }), {
    code: "invalid_environment",
  });
  await assert.rejects(next.handlers.removeCustom({ agentId: "codex" }), { code: "builtin" });
  await next.handlers.removeCustom({ agentId });
  assert.equal((await next.handlers.status({})).agents.length, 5);
});

test("damaged preferences remain untouched", async (t) => {
  const { start, dataDir } = await fixture(t);
  const file = await put(join(dataDir, "programs.json"), "{broken");
  await assert.rejects(start().handlers.configure({ agentId: "codex", enabled: false }), {
    code: "load_failed",
    message: "load_failed",
  });
  assert.equal(await readFile(file, "utf8"), "{broken");
});

test("a draft probe executes only --version and never registers the draft", async (t) => {
  const { options, start, bin, dataDir } = await fixture(t);
  const file = await put(join(bin, "sample"), "fixture");
  options.run = async ({ command, args }) => {
    assert.equal(command, file);
    assert.deepEqual(args, ["--version"]);
    return { exitCode: 0, stdout: "1.0.2" };
  };
  const setup = start();
  const api = setup.handlers;
  const events: unknown[] = [];
  setup.subscribe((event) => events.push(event));
  assert.deepEqual(await api.test({ agentId: "draft", command: "sample", args: ["--custom"] }), {
    ok: true,
  });
  assert.equal(events.length, 0);
  await assert.rejects(readFile(join(dataDir, "programs.json")), { code: "ENOENT" });
  assert.equal((await api.status({})).agents.length, 5);
});
