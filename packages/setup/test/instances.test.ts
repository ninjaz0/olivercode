import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SetupApi } from "@olivercode/contracts";
import { sessionScope } from "../../agents/src/vendors/instance.ts";
import { displayOptions, downloadBinary, getLaunches } from "../src/index.ts";
import { pins, previousPins } from "../src/registry.ts";
import { fixture, put } from "./fixture.ts";

test("旧明文只有在所有值都能从系统读回后才替换，重启后也能用", async (t) => {
  const { start, bin, dataDir, options, adapters } = await fixture(t);
  const path = await put(join(bin, "demo"), "fake");
  const secret = "legacy-value-private";
  const old = JSON.stringify([
    { agentId: "custom-old", name: "旧程序", path, enabled: true, args: [], env: { KEY: secret } },
  ]);
  const file = await put(join(dataDir, "programs.json"), old);
  options.run = async () => ({ exitCode: 0, stdout: "1.0.0" });
  const vault = options.vault;
  const events: unknown[] = [];
  for (const fail of ["unavailable", "readback", "write"]) {
    options.vault =
      fail === "unavailable"
        ? undefined
        : async (r) => {
            if (fail === "write") throw new Error(secret);
            return { storage: "encrypted", value: r.action === "get" ? "wrong" : undefined };
          };
    const service = start();
    service.subscribe((e) => events.push(e));
    const status = await service.handlers.status({});
    assert.equal(status.agents.at(-1)?.storage, "migration_pending");
    assert.equal(await readFile(file, "utf8"), old);
    await assert.rejects(service.handlers.configure({ agentId: "custom-old", enabled: false }), {
      code: "migration_pending",
    });
    await service.close();
  }
  options.vault = vault;
  const service = start();
  service.subscribe((e) => events.push(e));
  assert.equal((await service.handlers.status({})).agents.at(-1)?.storage, "encrypted");
  assert.ok(!(await readFile(file, "utf8")).includes(secret));
  assert.ok(!JSON.stringify(events).includes(secret));
  await service.close();
  assert.equal((await getLaunches(start(), adapters)).at(-1)?.env?.KEY, secret);
});
test("临时变量重启失效，不能从同名系统变量或其它实例回退", async (t) => {
  const { start, bin, options, adapters, dataDir } = await fixture(t);
  options.vault = undefined;
  options.run = async () => ({ exitCode: 0, stdout: "1.1.1" });
  const command = await put(join(bin, "demo"), "fake");
  const s = start();
  const added = await s.handlers.addCustom({
    command,
    args: [],
    name: "样例",
    env: { KEY: "private-value" },
  });
  assert.equal(added.storage, "memory");
  assert.equal((await getLaunches(s, adapters))[0]?.env?.KEY, "private-value");
  assert.ok(!(await readFile(join(dataDir, "programs.json"), "utf8")).includes("private-value"));
  const next = start();
  const info = (await next.handlers.status({})).agents.at(-1);
  assert.deepEqual(info?.missingEnv, ["KEY"]);
  assert.equal(info?.state, "broken");
  assert.deepEqual(await getLaunches(next, adapters), []);
});
test("两个配置目录、共享登录的任务和旧会话的代际分开核对", async (t) => {
  const { start, bin, options, adapters } = await fixture(t);
  await put(join(bin, "claude"), "fake");
  options.run = async () => ({ exitCode: 0, stdout: "9.2.3" });
  const service = start();
  const api = service.handlers;
  const agentId = "claude";
  const work = await api.addAccount({ driverId: agentId, name: "工作" });
  const other = await api.addAccount({
    driverId: agentId,
    name: "共用工作",
    shareWith: work.agentId,
  });
  const personal = await api.configure({ agentId, env: { KEY: "personal-value" } });
  await api.configure({ agentId: work.agentId, env: { KEY: "work-value" } });
  assert.equal(work.configDir, other.configDir);
  assert.notEqual(work.configDir, personal.configDir);
  const launches = await getLaunches(service, adapters);
  assert.deepEqual(
    launches.map((l) => l.env?.KEY),
    ["personal-value", "work-value", undefined],
  );
  assert.equal(launches[1]?.env?.CLAUDE_CONFIG_DIR, work.configDir);
  const login = await service.login(other.agentId);
  assert.equal(login?.env.CLAUDE_CONFIG_DIR, work.configDir);
  assert.equal(login?.env.KEY, undefined);
  const scope = sessionScope(work.agentId, launches[1]?.revision);
  const id = scope.wrap("abc");
  assert.throws(() => sessionScope(other.agentId, launches[2]?.revision).unwrap(id));
  const input = { agentId: work.agentId };
  let running = true;
  options.tasks = async () =>
    launches.map((a, i) => ({
      agentId: a.id,
      title: a.id,
      taskId: String(i),
      state: running ? "running" : "completed",
    }));
  const impact = await api.loginImpact(input);
  assert.deepEqual(
    impact.tasks.map((r) => r.taskId),
    ["1", "2"],
  );
  await assert.rejects(service.rotateLogin(work.agentId, impact), { code: "tasks_busy" });
  running = false;
  await assert.rejects(service.rotateLogin(work.agentId, impact), { code: "plan_expired" });
  await service.rotateLogin(work.agentId, await api.loginImpact(input));
  const after = await getLaunches(service, adapters);
  assert.equal(after[0]?.revision, launches[0]?.revision);
  assert.notEqual(after[2]?.revision, launches[2]?.revision);
  assert.throws(() => sessionScope(work.agentId, after[1]?.revision).unwrap(id));
});
test("手填型号必须试选成功，显示顺序和隐藏不制造能力，旧报告不覆盖新登录", async (t) => {
  const { start, bin, options, adapters } = await fixture(t);
  await put(join(bin, "codex"), "fake");
  options.run = async () => ({ exitCode: 0, stdout: "9.1.0" });
  options.tryModel = async (_, id) => id === "beta";
  const s = start(),
    api = s.handlers,
    agentId = "codex";
  await api.status({});
  const report = {
    models: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    checkedAt: 10,
    projectDir: "project",
  };
  await s.observe(agentId, undefined, report);
  const models = [
    { id: "b", label: "快" },
    { id: "a", hidden: true },
    { id: "beta" },
    { id: "gamma" },
  ];
  const result = await api.configure({ agentId, models, defaultModelId: "b" });
  assert.deepEqual(
    result.models?.map((m) => m.verification),
    ["reported", "reported", "pending", "pending"],
  );
  const option = displayOptions(
    [
      {
        id: "model",
        type: "select",
        category: "model",
        name: "模型",
        currentValue: "a",
        options: [
          { name: "A", value: "a" },
          { name: "B", value: "b" },
        ],
      },
    ],
    models,
    "b",
  )[0];
  assert.ok(option?.type === "select");
  assert.deepEqual(option.options, [{ name: "快", value: "b" }]);
  await assert.rejects(api.configure({ agentId, defaultModelId: "beta" }), {
    code: "unverified_model",
  });
  await assert.rejects(api.testModel({ agentId, modelId: "gamma" }), { code: "unverified_model" });
  await api.testModel({ agentId, modelId: "beta" });
  await api.configure({ agentId, defaultModelId: "beta" });
  assert.deepEqual((await getLaunches(s, adapters))[0]?.extraModels, ["beta"]);
  assert.equal((await start().handlers.status({})).agents[0]?.models?.[0]?.verification, "stale");
  await s.rotateLogin(agentId, await api.loginImpact({ agentId }));
  await s.observe(agentId, undefined, report);
  const fresh = (await api.status({})).agents[0];
  assert.equal(fresh?.defaultModelId, undefined);
  assert.ok(fresh?.models?.every((m) => m.verification === "pending"));
});
test("厂商目录只读，拦截权限和配置覆盖，不能删除强制确认参数", async (t) => {
  const { start, options } = await fixture(t);
  let runs = 0;
  options.run = async () => {
    runs++;
    return { exitCode: 1, stdout: "" };
  };
  const api = start().handlers;
  const list = await api.catalog({ source: "vendors" });
  assert.equal(list.items.length, 12);
  assert.equal(list.items.find((i) => i.sourceId === "pi")?.action, "local");
  assert.match(list.items.find((i) => i.sourceId === "pi")?.command ?? "", /--mode rpc --no-tools/);
  assert.equal(runs, 0);
  const { agentId } = await api.addAccount({ driverId: "fx", name: "fx" });
  for (const args of [
    ["acp"],
    ["--yolo"],
    ["--dangerously-skip-permissions"],
    ["--approval-mode", "auto"],
    ["--config=foo"],
    ["--resume"],
    ["--", "--yes"],
    ["login"],
  ])
    await assert.rejects(api.configure({ agentId, args }), { code: "unsafe_argument" });
  for (const key of [
    "Path",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "NODE_OPTIONS",
    "CLI_SKIP_PERMISSIONS",
    "GIT_DIR",
    "ANTHROPIC_TRUST_ALL",
  ])
    await assert.rejects(api.configure({ agentId, env: { [key]: "sample" } }), {
      code: "invalid_environment",
    });
  await assert.rejects(api.addAccount({ driverId: "fx", name: "other" }), { code: "shared_login" });
});
test("更新只取元数据，不启动会话，执行前复查安装凭据、预览版本和任务", async (t) => {
  const { start, options, bin } = await fixture(t);
  let runs = 0,
    downloads = 0,
    latest = "2.0.0",
    working = false;
  const program = join(bin, "codex");
  options.managed = true;
  options.latest = async () => latest;
  options.download = async () => {
    downloads++;
    return Buffer.from("# mock");
  };
  options.tasks = async () =>
    working ? [{ agentId: "other", title: "忙", state: "running", taskId: "t" }] : [];
  options.run = async ({ args }) => {
    runs++;
    if (args[0] !== "--version") await put(program, "fake");
    return { exitCode: 0, stdout: "1.0.0" };
  };
  const api = start().handlers,
    agentId = "codex",
    input = { agentId, runId: "i" };
  await api.checkUpdates({});
  await api.status({});
  await assert.rejects(api.install(input), { code: "plan_expired" });
  const plan = await api.installPlan({ agentId });
  assert.equal(runs + downloads, 0);
  await api.install({ ...input, planId: plan.planId });
  assert.equal(downloads, 1);
  const before = runs;
  const result = await api.checkUpdates({});
  assert.equal(result.agents[0]?.update?.canUpdate, true);
  const update = await api.installPlan({ agentId });
  assert.equal(runs, before);
  latest = "2.1.0";
  await assert.rejects(api.install({ ...input, planId: update.planId }), { code: "plan_expired" });
  assert.equal(downloads, 1);
  latest = "2.0.0";
  working = true;
  await assert.rejects(
    api.install({ ...input, planId: (await api.installPlan({ agentId })).planId }),
    { code: "tasks_busy" },
  );
  working = false;
  const stale = await api.installPlan({ agentId });
  await put(program, "unrelated replacement");
  await assert.rejects(api.install({ ...input, planId: stale.planId }), { code: "manual_update" });
  assert.equal((await api.checkUpdates({})).agents[0]?.update?.canUpdate, false);
  assert.equal(downloads, 1);
});
test("ACP 安装固定平台、来源和摘要，申请预览不下载，损坏后不能启动", async (t) => {
  const { start, options, adapters } = await fixture(t);
  let downloads = 0;
  const good = Buffer.from("mock for one installer");
  options.binary = async () => (++downloads === 1 ? Buffer.from("wrong bytes") : good);
  const s = start(),
    api = s.handlers;
  const items = (await api.catalog({ source: "registry", query: "GitLab Duo" })).items;
  const entry = items.find((i) => i.action === "install");
  assert.ok(entry?.integrity);
  const pin = pins.find((p) => p.sha256 === entry.integrity);
  assert.ok(pin);
  const original = pin.sha256;
  t.after(() => {
    pin.sha256 = original;
  });
  pin.sha256 = createHash("sha256").update(good).digest("hex");
  const agentId = entry.sourceId;
  const preview = async () =>
    SetupApi.methods.installPlan.output.parse(await api.installPlan({ agentId }));
  const plan = await preview();
  assert.equal(plan.integrity, pin.sha256);
  assert.equal(plan.launch, entry.command);
  assert.equal(downloads, 0);
  const run = { agentId, runId: "first", planId: plan.planId };
  await assert.rejects(api.install(run), { code: "verify_failed" });
  await assert.rejects(api.install(run), { code: "plan_expired" });
  await api.install({ ...run, planId: (await preview()).planId });
  const [launch] = await getLaunches(s, adapters);
  assert.ok(launch);
  await put(launch.command, "changed");
  assert.deepEqual(await getLaunches(s, adapters), []);
});

test("多实例只查一次发行版本，待审批任务阻止安装，安装中途变忙也不会运行脚本", async (t) => {
  const { start, bin, options } = await fixture(t);
  await put(join(bin, "codex"), "fake");
  const seen: string[] = [];
  const actions: string[] = [];
  let busy = false;
  options.managed = true;
  options.latest = async (url) => {
    seen.push(url);
    return "9.2.0";
  };
  options.run = async ({ args }) => {
    actions.push(args.join(" "));
    return { exitCode: 0, stdout: "9.1.0" };
  };
  options.tasks = async () =>
    busy ? [{ agentId: "codex", taskId: "1", title: "审批", state: "awaiting_approval" }] : [];
  options.download = async () => {
    busy = true;
    return Buffer.from("# no execution");
  };
  const api = start().handlers;
  await api.status({});
  await api.addAccount({ driverId: "codex", name: "second" });
  await api.updatePreferences({ notify: false, minutes: 5 });
  assert.deepEqual(seen, []);
  const result = await api.checkUpdates({});
  assert.deepEqual(seen, ["https://registry.npmjs.org/@openai/codex/latest"]);
  for (const a of result.agents.filter((a) => a.driverId === "codex")) {
    assert.equal(a.update?.state, "available");
    assert.equal(a.update?.canUpdate, false);
    assert.equal(a.update?.owner, "unknown");
  }
  const spec = { agentId: "claude" };
  await assert.rejects(
    api.install({ ...spec, runId: "x", planId: (await api.installPlan(spec)).planId }),
    { code: "tasks_busy" },
  );
  assert.ok(actions.every((arg) => arg === "--version"));
});
test("不支持的平台只能查看目录，不能用来源不明的分发安装", async (t) => {
  const { start, options } = await fixture(t);
  options.system.platform = "win32";
  const api = start().handlers;
  const { items } = await api.catalog({ source: "registry" });
  const manual = items.find((i) => i.action === "manual");
  const unsupported = items.find((i) => i.action === "unsupported");
  assert.ok(manual && unsupported);
  for (const item of [manual, unsupported])
    await assert.rejects(api.installPlan({ agentId: item.sourceId }), { code: "no_installer" });
  assert.equal((await api.addAccount({ driverId: "kiro", name: "Kiro" })).minimumVersion, "2.0.0");
});

test("固定发布地址只允许跳到官方文件服务一次，临时参数不会出现在进度中", async () => {
  const pin = pins.find((p) => p.source.startsWith("https://github.com/"));
  assert.ok(pin);
  const updates: number[] = [];
  const input = {
    url: pin.source,
    progress: (n: number) => updates.push(n),
    signal: new AbortController().signal,
  };
  const redirect = (host: string) =>
    Response.redirect(`https://${host}/asset?signature=private-test`);
  let attempts = 0;
  const result = await downloadBinary(input, async (_, config) => {
    assert.equal(config?.redirect, "manual");
    assert.equal(config?.credentials, "omit");
    return ++attempts === 1
      ? redirect("release-assets.githubusercontent.com")
      : new Response("abc", { headers: { "content-length": "3" } });
  });
  assert.equal(result.toString(), "abc");
  assert.deepEqual(updates, [99]);
  for (const host of ["example.org", "release-assets.githubusercontent.com"]) {
    attempts = 0;
    await assert.rejects(
      downloadBinary(input, async () => {
        attempts++;
        return redirect(host);
      }),
      { code: "download_failed" },
    );
    assert.equal(attempts, host === "example.org" ? 1 : 2);
  }
});

test("未知参数必须由桌面按本次配置确认，重启保留，改值重问，密钥和绕过权限始终拒绝", async (t) => {
  const { start, options, bin } = await fixture(t);
  options.managed = true;
  const confirmed = new WeakSet<object>();
  options.confirmedArguments = confirmed;
  options.run = async () => ({ exitCode: 0, stdout: "1.2.3" });
  await put(join(bin, "demo"), "fake");
  const api = start().handlers;
  const input = {
    name: "demo",
    command: "demo",
    args: ["acp", "--language", "中文", "--line-width=80"],
    env: {},
  };
  await assert.rejects(api.addCustom(input), { code: "unknown_argument" });
  confirmed.add(input);
  const { agentId } = await api.addCustom(input);
  const next = start().handlers;
  const saved = (await next.status({})).agents.find((a) => a.agentId === agentId);
  assert.deepEqual(saved?.args, input.args);
  const patch = { agentId, args: ["--language", "English"] };
  await assert.rejects(next.configure(patch), { code: "unknown_argument" });
  confirmed.add(patch);
  assert.deepEqual((await next.configure(patch)).args, patch.args);
  for (const arg of [
    "--auto-approve",
    "--no-ask",
    "--ignore-permissions",
    "--dangerously-skip-permissions",
    "--yes",
    "--approval-mode=auto",
    "--resume",
    "--api-key=example",
    "--header=Bearer test",
  ]) {
    const update = { agentId, args: [arg] };
    confirmed.add(update);
    await assert.rejects(next.configure(update), {
      code: /api-key|Bearer/.test(arg) ? "secret_argument" : "unsafe_argument",
    });
  }
});

test("收藏与备用型号不能伪造可用模型，恢复偏好时不改变独立账号或相邻变量", async (t) => {
  const { start, options, adapters, bin, secrets } = await fixture(t);
  await put(join(bin, "codex"), "fake");
  options.run = async () => ({ exitCode: 0, stdout: "9.0.0" });
  options.permissionCeiling = "edit";
  const manager = start(),
    api = manager.handlers;
  assert.equal((await api.policy({})).permissionCeiling, "edit");
  await api.status({});
  const base = await api.configure({ agentId: "codex", env: { KEY: "personal-test" } });
  const second = await api.addAccount({ driverId: "codex", name: "第二个" });
  const { agentId } = second;
  const chosen = await api.configure({
    agentId,
    env: { KEY: "work-test" },
    color: "blue",
    timeoutSeconds: 105,
    loginMethod: "chat-gpt",
  });
  assert.equal(chosen.color, "blue");
  const launch = (await getLaunches(manager, adapters)).find((a) => a.id === agentId);
  assert.ok(launch);
  assert.equal(launch.responseMs, 105000);
  await manager.observe(agentId, launch.revision, {
    checkedAt: Date.now(),
    models: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
  });
  const models = [{ id: "a" }, { id: "b", favorite: true }, { id: "c", favorite: true }];
  await assert.rejects(api.configure({ agentId, models, fallbackModelId: "c" }), {
    code: "unverified_model",
  });
  const updated = await api.configure({
    agentId,
    models,
    defaultModelId: "a",
    fallbackModelId: "b",
  });
  assert.equal(updated.fallbackModelId, "b");
  const displayed = displayOptions(
    [
      {
        id: "model",
        type: "select",
        name: "型号",
        category: "model",
        currentValue: "a",
        options: [
          { name: "A", value: "a" },
          { name: "B", value: "b" },
        ],
      },
    ],
    models,
    "removed",
    "b",
  )[0];
  assert.ok(displayed?.type === "select");
  assert.equal(displayed.currentValue, "b");
  assert.deepEqual(
    displayed.options.map((o) => o.value),
    ["b", "a"],
  );
  const next = start();
  const saved = (await next.handlers.status({})).agents.find((a) => a.agentId === agentId);
  assert.equal(saved?.loginMethod, "chat-gpt");
  assert.equal(saved?.color, "blue");
  assert.equal(saved?.fallbackModelId, "b");
  const reset = await next.handlers.configure({ agentId, reset: true });
  assert.equal(reset.loginGroupId, chosen.loginGroupId);
  assert.notEqual(reset.loginGroupId, base.loginGroupId);
  assert.equal(reset.configDir, chosen.configDir);
  assert.equal(reset.color, undefined);
  assert.equal(reset.timeoutSeconds, undefined);
  assert.equal(reset.defaultModelId, undefined);
  assert.equal(reset.fallbackModelId, undefined);
  assert.deepEqual(reset.envNames, []);
  assert.deepEqual([...secrets.values()], ["personal-test"]);
});

test("Pi 只允许思考等级，拒绝覆盖工具、会话或加载扩展", async (t) => {
  const { start, options } = await fixture(t);
  options.managed = true;
  const api = start().handlers;
  const pi = await api.addAccount({ driverId: "pi", name: "Pi" });
  assert.equal(pi.canIsolate, true);
  assert.ok(pi.configDir?.endsWith(join(".pi", "agent")));
  for (const args of [
    ["--tools", "bash"],
    ["-e", "extension.js"],
    ["--session-dir", "other"],
    ["--thinking", "unknown"],
  ]) {
    await assert.rejects(api.configure({ agentId: pi.agentId, args }), { code: "unsafe_argument" });
  }
});

test("无人操作时仅更新自己安装的程序，忙碌和登录期间跳过，关闭开关后不再下载", async (t) => {
  const { start, bin, options } = await fixture(t);
  let version = "1.0.0",
    latest = "2.0.0",
    downloads = 0,
    checking = false,
    busy = true;
  const program = join(bin, "codex");
  options.managed = true;
  options.latest = async () => latest;
  options.download = async () => {
    downloads++;
    return Buffer.from("# mock");
  };
  options.tasks = async () =>
    busy ? [{ agentId: "test", title: "等一下", state: "awaiting_answer", taskId: "t" }] : [];
  options.loggingIn = () => checking;
  options.run = async ({ args }) => {
    if (args[0] !== "--version") {
      if (downloads > 1) version = latest;
      await put(program, version);
    }
    return { exitCode: 0, stdout: version };
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const service = start(),
    api = service.handlers,
    agentId = "codex";
  busy = false;
  await api.status({});
  await api.install({ agentId, runId: "i", planId: (await api.installPlan({ agentId })).planId });
  assert.equal(downloads, 1);
  const turn = async () => new Promise<void>((resolve) => setImmediate(resolve));
  const tick = async () => {
    t.mock.timers.tick(300000);
    await api.status({});
    for (let n = 0; n < 12; n++) await turn();
  };
  await api.updatePreferences({ automatic: true, notify: false, minutes: 5 });
  busy = true;
  await tick();
  assert.equal(downloads, 1);
  busy = false;
  checking = true;
  await tick();
  assert.equal(downloads, 1);
  checking = false;
  const done = Promise.withResolvers<string>();
  service.subscribe((e) => {
    if (e.type === "install" && ["done", "failed"].includes(e.phase)) done.resolve(e.phase);
  });
  await tick();
  assert.equal(await done.promise, "done");
  assert.equal(downloads, 2);
  assert.equal((await api.status({})).agents[0]?.version, "2.0.0");
  latest = "3.0.0";
  await api.updatePreferences({ automatic: false, notify: false, minutes: 5 });
  await tick();
  assert.equal(downloads, 2);
});

test("助手专用选项保存在实例中，重启生效，重置后不再传给会话", async (t) => {
  const { start, bin, options, adapters } = await fixture(t);
  for (const name of ["claude", "copilot", "kiro-cli"]) await put(join(bin, name), "fake");
  options.run = async () => ({ exitCode: 0, stdout: "3.5.0" });
  const s = start();
  const copilot = await s.handlers.addAccount({ driverId: "copilot", name: "Copilot" });
  const kiro = await s.handlers.addAccount({ driverId: "kiro", name: "Kiro" });
  const vendor = { chrome: true, disabledSkills: ["alpha"], disabledTools: ["WebFetch"] };
  await s.handlers.configure({ agentId: "claude", vendor });
  await s.handlers.configure({
    agentId: copilot.agentId,
    vendor: { disabledServers: ["browser-use"], agent: "reviewer" },
  });
  await s.handlers.configure({ agentId: kiro.agentId, vendor: { agent: "docs" } });
  await assert.rejects(s.handlers.configure({ agentId: "anti", vendor }), {
    code: "invalid_argument",
  });
  await s.close();
  const second = start();
  const status = await second.handlers.status({});
  assert.deepEqual(status.agents.find((a) => a.agentId === "claude")?.vendor, vendor);
  const launches = await getLaunches(second, adapters);
  assert.deepEqual(launches.find((a) => a.id === "claude")?.vendor, vendor);
  assert.deepEqual(launches.find((a) => a.id === copilot.agentId)?.args?.slice(-2), [
    "--disable-mcp-server=browser-use",
    "--agent=reviewer",
  ]);
  assert.equal(launches.find((a) => a.id === kiro.agentId)?.kiroMode, "docs");
  const reset = await second.handlers.configure({ agentId: "claude", reset: true });
  assert.equal(reset.vendor, undefined);
  assert.equal(
    (await getLaunches(second, adapters)).find((a) => a.id === "claude")?.vendor,
    undefined,
  );
});

test("目录先装指定旧版，重启后保留，更新和回退按原账号与获准版本校验", async (t) => {
  const { start, adapters, options } = await fixture(t);
  const oldData = Buffer.from("earlier test release");
  const newData = Buffer.from("current test release");
  let corrupt = false;
  options.binary = async ({ url }) =>
    corrupt ? Buffer.from("tamper") : url.includes("/10.10.0/") ? oldData : newData;
  const first = start().handlers;
  const item = (await first.catalog({ source: "registry", query: "GitLab Duo" })).items[0];
  assert.ok(item?.integrity);
  const { sourceId: agentId } = item;
  assert.deepEqual(item.registryVersions, ["10.11.0", "10.10.0"]);
  const latest = pins.find((p) => p.sha256 === item.integrity);
  const earlier = previousPins.find((p) => p.id === latest?.id && p.platform === latest?.platform);
  assert.ok(latest && earlier);
  const trial = await downloadBinary(
    { url: earlier.source, progress: () => {}, signal: new AbortController().signal },
    async () => new Response("earlier test release"),
  );
  assert.deepEqual(Buffer.from(trial), oldData);
  for (const [pin, data] of [
    [latest, newData],
    [earlier, oldData],
  ] as const) {
    const sha = pin.sha256;
    t.after(() => {
      pin.sha256 = sha;
    });
    pin.sha256 = createHash("sha256").update(data).digest("hex");
  }
  await assert.rejects(first.installPlan({ agentId, version: "9999.0.0" }), {
    code: "no_installer",
  });
  const { planId } = await first.installPlan({ agentId, version: earlier.version });
  await assert.rejects(first.installPlan({ agentId, planId, version: "10.11.0" }), {
    code: "plan_expired",
  });
  await first.install({ agentId, runId: "install", planId });
  await first.configure({ agentId, name: "My Duo" });
  const second = start();
  const api = second.handlers;
  assert.equal((await api.status({})).agents.at(-1)?.version, earlier.version);
  const before = (await getLaunches(second, adapters))[0];
  assert.equal(before?.integrity, earlier.sha256);
  const result = (await api.checkUpdates({ agentId })).agents.at(-1);
  assert.equal(result?.update?.owner, "registry");
  assert.equal(result?.update?.canUpdate, true);
  const update = async () =>
    api.install({ agentId, runId: "update", planId: (await api.installPlan({ agentId })).planId });
  corrupt = true;
  await assert.rejects(update(), { code: "verify_failed" });
  assert.equal((await getLaunches(second, adapters))[0]?.command, before?.command);
  corrupt = false;
  await update();
  const installed = (await api.status({})).agents.filter((a) => a.agentId === agentId);
  assert.equal(installed.length, 1);
  assert.equal(installed[0]?.name, "My Duo");
  assert.equal(installed[0]?.version, "10.11.0");
  assert.equal((await getLaunches(second, adapters))[0]?.integrity, latest.sha256);
  const old = await api.installPlan({ agentId, version: earlier.version });
  await api.install({ agentId, runId: "restore", planId: old.planId });
  assert.equal((await getLaunches(second, adapters))[0]?.command, before?.command);
  assert.ok(before?.command);
  const remove = { agentId, removeVersion: earlier.version };
  const alias = await api.addCustom({ command: before.command, name: "共用", args: [], env: {} });
  await assert.rejects(api.removeCustom(remove), { code: "program_shared" });
  await assert.rejects(
    api.removeCustom({ agentId: alias.agentId, removeVersion: earlier.version }),
    { code: "not_managed" },
  );
  await api.removeCustom({ agentId: alias.agentId });
  await put(before.command, "different file");
  await assert.rejects(api.removeCustom(remove), { code: "program_remove_failed" });
  assert.ok((await api.status({})).agents.some((a) => a.agentId === agentId));
  await put(before.command, oldData);
  await api.removeCustom(remove);
  await assert.rejects(readFile(before.command), { code: "ENOENT" });
});
