import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ServiceError, SetupAgent } from "@olivercode/contracts";
import { createSetup, getLogin } from "@olivercode/setup";
import { createTerminals } from "@olivercode/terminal";
import { aiEnvironment, childEnvironment } from "../src/config.ts";
import { authorizeProgram } from "../src/consent.ts";
import { agentProvider, setupIO, setupOptions } from "../src/programs.ts";

test("only the native picker grants a program path, not arguments or environment", async () => {
  const dialogs: string[] = [];
  const check = (
    method: string,
    input: object,
    accept = true,
    tested?: { command: string; args: string[] },
  ) =>
    authorizeProgram(
      { service: "setup", method, input },
      {
        tested,
        status: async () => [
          SetupAgent.parse({
            agentId: "anti",
            name: "测试工具",
            path: "old",
            enabled: true,
            state: "ready",
            source: "builtin",
            args: ["acp"],
          }),
        ],
        plan: async () => ({
          command: "setup --install",
          source: "https://example.invalid/script",
        }),
        picked: async (path) => path === "selected",
        confirm: async (message, detail) => {
          dialogs.push(`${message}\n${detail}`);
          return accept;
        },
      },
    );
  const agentId = "anti";
  await check("configure", { agentId, enabled: true });
  await check("configure", { agentId, path: "selected", args: ["acp"] });
  await check("addCustom", { name: "测试", command: "selected" });
  await check("test", { agentId });
  assert.equal(dialogs.length, 0);
  await check("configure", { agentId, path: "typed" });
  await check("configure", { agentId, path: "selected", args: ["--test", "two words"] });
  await check("configure", { agentId, env: { EXAMPLE: "never log this" } });
  const draft = await check("test", { agentId, command: "test path", args: ["--inspect"] });
  assert.ok(draft);
  await check("addCustom", { name: "同一个命令", ...draft }, true, draft);
  assert.equal(dialogs.length, 4);
  await check("addCustom", { name: "测试", command: "selected", env: { EXAMPLE: "private" } });
  await assert.rejects(
    check("install", { agentId, runId: "one" }, false),
    (err) => err instanceof ServiceError && err.code === "cancelled",
  );
  await check("updatePreferences", { notify: true, minutes: 30, automatic: false });
  assert.equal(dialogs.length, 6);
  await assert.rejects(
    check("updatePreferences", { notify: false, minutes: 30, automatic: true }, false),
    { code: "cancelled" },
  );
  assert.match(dialogs[6] ?? "", /自动更新.*助手/);
  await assert.rejects(check("configure", { agentId, vendor: { chrome: true } }, false), {
    code: "cancelled",
  });
  assert.match(dialogs[7] ?? "", /Chrome/);
  await assert.rejects(check("configure", { agentId, vendor: { agent: "reviewer" } }, false), {
    code: "cancelled",
  });
  assert.match(dialogs[8] ?? "", /reviewer/);
  assert.match(dialogs[0] ?? "", /测试工具[\s\S]*"typed" "acp"/);
  assert.match(dialogs[1] ?? "", /"selected" "--test" "two words"/);
  assert.match(dialogs[2] ?? "", /EXAMPLE/);
  assert.match(dialogs[3] ?? "", /"test path" "--inspect"/);
  assert.doesNotMatch(dialogs.join(""), /private|never log this/);
  assert.match(dialogs[5] ?? "", /测试工具[\s\S]+example.invalid\/script[\s\S]+setup --install/);
  for (const patch of [
    { command: "another" },
    { args: ["--changed"] },
    { env: { A: "private" } },
  ]) {
    await assert.rejects(
      check("addCustom", { name: "改过的命令", ...draft, ...patch }, false, draft),
    );
  }
});

test("isolated version probe and a temporary fake ACP peer use the supplied home, proxies and commands", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-provider-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = aiEnvironment(root, {
    PATH: root,
    HTTPS_PROXY: "http://localhost:1",
    NODE_OPTIONS: "unsafe",
    EXAMPLE_KEY: "omit",
  });
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.EXAMPLE_KEY, undefined);
  const win = process.platform === "win32";
  const program = join(root, win ? "codex.cmd" : "codex");
  const setVersion = (version: string) =>
    writeFile(program, win ? `@echo ${version}\r\n` : `#!/bin/sh\necho ${version}\n`, {
      mode: 0o700,
    });
  await setVersion("9.2.1");
  const peer = join(root, "peer.mjs");
  await writeFile(
    peer,
    [
      'import { createInterface } from "node:readline";',
      'if (process.env.HOME !== process.cwd() || process.env.HTTPS_PROXY !== "http://localhost:1") process.exit(1);',
      `if (process.env.CODEX_PATH !== ${JSON.stringify(program)}) process.exit(1);`,
      "for await (const line of createInterface({input:process.stdin})) {",
      "  const {id}=JSON.parse(line);",
      '  console.log(JSON.stringify({jsonrpc:"2.0",id,result:{protocolVersion:1, agentInfo:{name:"fake",version:"2.18.0"},agentCapabilities:{},authMethods:[]}}));',
      "}",
    ].join("\n"),
  );
  const setup = createSetup({
    dataDir: join(root, "storage"),
    system: {
      platform: win ? "win32" : "linux",
      homeDir: root,
      path: root,
      systemBins: [],
      projectDirs: () => [],
    },
    ...setupIO({ ...childEnvironment(root), ...env }),
  });
  t.after(() => setup.close());
  const provide = agentProvider(
    {
      mode: "external",
      homeDir: root,
      env,
      terminalEnv: {},
      adapters: { codex: peer, claude: peer },
    },
    process.execPath,
    setup,
  );
  const first = await provide();
  assert.deepEqual([...first.keys()], ["codex"]);
  const factory = first.get("codex");
  assert.ok(factory);
  const agent = factory(root, () => {});
  try {
    assert.equal((await agent.status()).installed, true);
  } finally {
    await agent.close();
  }
  assert.equal((await provide()).get("codex"), factory);
  assert.ok(factory.grantIdentity);
  assert.ok(agent.bindTools);
  assert.equal(factory.textOnly, undefined);
  const impact = await setup.handlers.loginImpact({ agentId: "codex" });
  await setup.rotateLogin("codex", impact);
  const rotated = (await provide()).get("codex");
  assert.ok(rotated?.grantIdentity);
  assert.notEqual(rotated.grantIdentity, factory.grantIdentity);
  await setVersion("9.2.2");
  await setup.handlers.refresh({});
  assert.notEqual((await provide()).get("codex"), rotated);
  await setup.handlers.configure({ agentId: "codex", enabled: false });
  assert.equal((await provide()).size, 0);
  await setup.handlers.configure({ agentId: "codex", enabled: true });
  assert.equal((await provide()).size, 1);
});

test("the sign-in window runs the chosen program's own sign-in with the reduced environment", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-signin-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const win = process.platform === "win32";
  // Never a vendor program. This one reports a version and echoes how it was started.
  await writeFile(
    join(root, "fake.cjs"),
    [
      "const a = process.argv.slice(2);",
      'if (a[0] === "--version") console.log("9.2.1 (Claude Code)");',
      'else console.log("args=" + a.join("+") + " home=" + (process.env.HOME === process.argv[1].replace(/.fake\\.cjs$/, "")) + " leaked=" + !!process.env.EXAMPLE_KEY);',
    ].join("\n"),
  );
  await writeFile(
    join(root, win ? "claude.cmd" : "claude"),
    win
      ? `@"${process.execPath}" "${join(root, "fake.cjs")}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${join(root, "fake.cjs")}" "$@"\n`,
    { mode: 0o700 },
  );
  process.env.EXAMPLE_KEY = "omit";
  t.after(() => delete process.env.EXAMPLE_KEY);
  const env = aiEnvironment(root, { PATH: root });
  const workers = new Set<Promise<void>>();
  const options = setupOptions(
    {
      dataDir: root,
      builtinDir: join(root, "tools"),
      gitPath: join(root, "git"),
      adapter: { id: "test", executable: process.execPath, script: join(root, "fake.mjs") },
      ai: {
        mode: "external",
        homeDir: root,
        env,
        terminalEnv: {},
        adapters: { codex: root, claude: root },
      },
    },
    new Set(),
    async () => "imported",
    workers,
  );
  // Finder's production search path includes Homebrew even with an isolated HOME.
  const setup = createSetup({
    ...options,
    system: { ...options.system, path: root, systemBins: [] },
  });
  const terminal = createTerminals({
    isTrusted: () => false,
    loginCommand: (agentId) => getLogin(setup, agentId),
  });
  t.after(async () => {
    await terminal.close();
    await setup.close();
    await Promise.all(workers);
  });
  const { agents } = await setup.handlers.refresh({});
  assert.equal(agents.find((a) => a.agentId === "claude")?.terminalLogin, true);
  let output = "";
  const ended = Promise.withResolvers<number | undefined>();
  terminal.subscribe((event) => {
    if (event.type === "output") output += event.data;
    if (event.type === "terminal" && !event.terminal.running)
      ended.resolve(event.terminal.exitCode);
  });
  const size = { cols: 200, rows: 20 };
  const info = await terminal.handlers.login({ terminalId: "a", agentId: "claude", ...size });
  assert.equal(info.loginAgentId, "claude");
  assert.equal(await ended.promise, 0);
  assert.match(output, /args=auth\+login\+--claudeai home=true leaked=false/);
  assert.deepEqual((await terminal.handlers.list({})).terminals, []);
  await assert.rejects(
    terminal.handlers.login({ terminalId: "b", agentId: "codex", ...size }),
    (error) => error instanceof ServiceError && error.code === "unsupported",
  );
});

test("simulation only inspects private home locations for the five providers", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-isolated-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const bin = join(root, ".local", "bin");
  await mkdir(bin, { recursive: true });
  const fake = join(bin, process.platform === "win32" ? "agy.cmd" : "agy");
  await writeFile(
    fake,
    process.platform === "win32" ? "@echo 9.2.1\r\n" : "#!/bin/sh\necho 9.2.1\n",
    { mode: 0o700 },
  );
  const options = setupOptions(
    {
      dataDir: root,
      builtinDir: join(root, "tools"),
      gitPath: join(root, "git"),
      adapter: { id: "test", executable: process.execPath, script: join(root, "fake.mjs") },
      ai: { mode: "simulation" },
    },
    new Set(),
    async () => "imported",
    new Set(),
  );
  assert.equal(options.system.homeDir, root);
  assert.equal(options.system.path, "");
  assert.deepEqual(options.system.systemBins, []);
  const setup = createSetup(options);
  t.after(() => setup.close());
  const { agents } = await setup.handlers.refresh({});
  assert.equal(agents.length, 5);
  assert.deepEqual(
    agents.filter((agent) => agent.path).map((agent) => agent.path),
    [fake],
  );
  assert.ok(agents.every((agent) => !agent.version && agent.state !== "ready"));
});

test("系统弹窗逐个列出陌生选项，取消和含密钥的命令都不产生许可", async () => {
  let allowed = false;
  const dialogs: string[] = [];
  const check = (args: string[], accept = false) =>
    authorizeProgram(
      {
        service: "setup",
        method: "addCustom",
        input: { name: "测试", command: "sample", args, env: {} },
      },
      {
        async status() {
          return [];
        },
        async picked() {
          return true;
        },
        async plan() {
          throw new Error();
        },
        approvedArguments() {
          allowed = true;
        },
        async confirm(_title, detail) {
          dialogs.push(detail);
          return accept;
        },
      },
    );
  await assert.rejects(check(["--locale", "zh-CN", "--verbose"]), { code: "cancelled" });
  assert.match(
    dialogs[0] ?? "",
    /软件不认识这个参数，它可能让 AI 不再询问你。[\s\S]*1\. "--locale"[\s\S]*2\. "zh-CN"[\s\S]*3\. "--verbose"/,
  );
  await assert.rejects(check(["--secret=private-value"], true), { code: "secret_argument" });
  assert.equal(dialogs.length, 1);
  assert.equal(allowed, false);
  await check(["--locale", "zh-CN"], true);
  assert.equal(allowed, true);
});

test("重置内置 AI 先列出变量名和受影响任务，取消后不允许提交", async () => {
  let shown = "";
  await assert.rejects(
    authorizeProgram(
      { service: "setup", method: "configure", input: { agentId: "codex", reset: true } },
      {
        status: async () => [
          SetupAgent.parse({
            agentId: "codex",
            name: "工作账号",
            enabled: true,
            state: "ready",
            source: "builtin",
            envNames: ["EXAMPLE_KEY"],
          }),
        ],
        impact: async () => ["原任务"],
        picked: async () => false,
        plan: async () => {
          throw new Error("unexpected");
        },
        confirm: async (title, detail) => {
          shown = title + detail;
          return false;
        },
      },
    ),
    { code: "cancelled" },
  );
  assert.match(shown, /恢复/);
  assert.match(shown, /EXAMPLE_KEY/);
  assert.match(shown, /原任务/);
});

test("目录程序仅在可核实的当前版本上询问系统确认，取消则保留", async () => {
  const agentId = "custom-registry-antigravity-acp";
  const agent = SetupAgent.parse({
    agentId,
    enabled: true,
    name: "Google Antigravity",
    source: "custom",
    state: "ready",
    path: "/private/registered/agy",
    version: "1.6.2",
    registryVersions: ["1.6.2", "1.5.32"],
  });
  const asked: string[] = [];
  const check = (removeVersion?: string) =>
    authorizeProgram(
      { service: "setup", method: "removeCustom", input: { agentId, removeVersion } },
      {
        status: async () => [agent],
        plan: async () => ({ command: "", source: "" }),
        picked: async () => false,
        confirm: async (_, detail) => {
          asked.push(detail);
          return false;
        },
      },
    );
  await check();
  await assert.rejects(check("1.5.32"), { code: "plan_expired" });
  assert.equal(asked.length, 0);
  await assert.rejects(check("1.6.2"), { code: "cancelled" });
  assert.match(asked[0] ?? "", /1\.6\.2[\s\S]*registered\/agy/);
});
