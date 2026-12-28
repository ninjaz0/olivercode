import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { ServiceError } from "@olivercode/contracts";
import {
  adapterEnvironment,
  childEnvironment,
  devDirectory,
  engineEnvironment,
} from "../src/config.ts";
import {
  fileTarget,
  localPath,
  previewRequest,
  relativeFile,
  saveName,
  selectedFolder,
  webAddress,
} from "../src/policy.ts";
import { cleanLog, createSettings, LocalLog } from "../src/storage.ts";
import { HostMessage } from "../src/transport.ts";
import {
  errorCode,
  makeClient,
  parseCall,
  parseEvent,
  parseResult,
  respond,
  secretCall,
} from "../src/wire.ts";

async function temp(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-shell-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

test("密钥不能走普通调用，专用通道拒绝其他服务和文件授权，失败只返回固定代码", async () => {
  const input = { taskId: "t", turnId: "r", requestId: "1", value: "fake-sentinel" };
  const call = { service: "secrets", method: "submit", input };
  const envelope = { type: "secret", id: 1, call };
  assert.ok(HostMessage.safeParse(envelope).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, grants: {} }).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, type: "call", grants: {} }).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, call: { ...call, service: "files" } }).success);
  const save = {
    service: "connect",
    method: "save",
    input: { planId: "plan", values: [{ name: "VALUE", value: "fake-only" }] },
  };
  assert.ok(HostMessage.safeParse({ ...envelope, call: save }).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, type: "call", grants: {}, call: save }).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, call: { ...save, method: "probe" } }).success);
  const list = { service: "vaults", method: "list", input: {} };
  assert.ok(HostMessage.safeParse({ ...envelope, call: list }).success);
  assert.ok(!HostMessage.safeParse({ ...envelope, type: "call", grants: {}, call: list }).success);
  assert.throws(() =>
    parseEvent({ service: "vaults", event: { type: "changed", value: input.value } }),
  );
  assert.throws(() => parseEvent({ service: "secrets", event: input }));
  assert.deepEqual(
    await respond(call, async () => {
      throw new Error(input.value);
    }),
    { ok: false, code: "operation_failed" },
  );
});

test("文案服务保存和刷新时只走密钥通道，不回显凭据，也不允许普通调用伪装成密钥请求", async () => {
  const endpoint = {
    protocol: "compatible",
    address: "http://127.0.0.1:11434/v1",
    key: "fake-writing-only",
  };
  for (const method of ["save", "models"]) {
    const input =
      method === "save" ? { ...endpoint, name: "本机", modelId: "fast", enabled: true } : endpoint;
    const call = { service: "text", method, input };
    const message = { type: "secret", id: 1, call };
    assert.ok(HostMessage.safeParse(message).success);
    assert.ok(!HostMessage.safeParse({ ...message, type: "call", grants: {} }).success);
    assert.deepEqual(
      await respond(call, async () => {
        throw new Error(endpoint.key);
      }),
      { ok: false, code: "operation_failed" },
    );
  }
  assert.ok(
    !HostMessage.safeParse({
      type: "secret",
      id: 1,
      call: { service: "text", method: "list", input: {} },
    }).success,
  );
  assert.throws(() =>
    parseEvent({ service: "text", event: { type: "changed", key: endpoint.key } }),
  );
});

test("代码网站连接只走密钥通道，不能在普通调用重放", async () => {
  const input = {
    kind: "gitlab",
    origin: "https://git.example.invalid",
    owner: "team/sub",
    name: "store",
    secret: "fake-site-secret",
    write: false,
    issues: false,
  };
  const call = { service: "forge", method: "connectSite", input };
  const m = { type: "secret", id: 1, call };
  assert.ok(HostMessage.safeParse(m).success);
  assert.ok(!HostMessage.safeParse({ ...m, type: "call", grants: {} }).success);
  assert.ok(!HostMessage.safeParse({ ...m, call: { ...call, method: "list" } }).success);
  assert.deepEqual(
    await respond(call, async () => {
      throw new Error(input.secret);
    }),
    { ok: false, code: "operation_failed" },
  );
});

test("工单连接只走密钥通道，确认只能引用旧计划，事件和失败不带密钥", async () => {
  const input = { tracker: "linear", secret: "fake-issue-sentinel" };
  const call = { service: "issues", method: "connect", input };
  const message = { type: "secret", id: 1, call };
  assert.ok(HostMessage.safeParse(message).success);
  assert.ok(!HostMessage.safeParse({ ...message, grants: {} }).success);
  assert.ok(!HostMessage.safeParse({ ...message, type: "call", grants: {} }).success);
  assert.ok(!HostMessage.safeParse({ ...message, call: { ...call, method: "execute" } }).success);
  assert.throws(() =>
    parseEvent({ service: "issues", event: { type: "issues_changed", reload: false, ...input } }),
  );
  assert.throws(() =>
    parseCall({
      service: "issues",
      method: "execute",
      input: { planId: crypto.randomUUID(), version: "v", body: "replacement" },
    }),
  );
  assert.deepEqual(
    await respond(call, async () => {
      throw new Error(input.secret);
    }),
    { ok: false, code: "operation_failed" },
  );
});

test("the bridge only exposes the contract and checks both directions", async () => {
  const sent: unknown[] = [];
  let receive = (_: unknown) => {};
  const client = makeClient(
    async (message) => {
      sent.push(message);
      return respond(message, async () => ({ path: null }));
    },
    (listener) => {
      receive = listener;
    },
  );
  assert.deepEqual(Object.keys(client).sort(), [
    "appearance",
    "balances",
    "computers",
    "connect",
    "delegates",
    "engine",
    "files",
    "flows",
    "forge",
    "git",
    "health",
    "issues",
    "local",
    "outside",
    "remote",
    "schedules",
    "secrets",
    "settings",
    "setup",
    "shell",
    "speech",
    "terminal",
    "text",
    "tools",
    "usage",
    "vaults",
  ]);
  assert.equal("read" in client.vaults, false);
  assert.equal("resolve" in client.vaults, false);
  assert.equal("invoke" in client.shell, false);
  assert.equal("request" in client.local, false);
  await assert.rejects(client.local.apply({ planId: "arbitrary" }));
  await assert.rejects(client.local.backup({ path: "/arbitrary" } as never));
  assert.equal("request" in client.forge, false);
  await assert.rejects(
    client.forge.execute({
      actionId: crypto.randomUUID(),
      planId: crypto.randomUUID(),
      version: "v",
      body: "replace",
    } as never),
  );
  assert.deepEqual(await client.shell.pickFolder({}), { path: null });
  await assert.rejects(client.shell.pickFolder({ extra: true } as never));
  await assert.rejects(client.shell.setBadge({ waiting: -1 }));
  await assert.rejects(client.engine.request({ type: "run" } as never));
  await assert.rejects(client.git.status({ workDir: ".", args: ["--help"] } as never));
  await assert.rejects(client.git.push({ force: true } as never));
  assert.equal(sent.length, 1);
  for (const method of ["__proto__", "toString", "constructor", "subscribe", "send", ""]) {
    assert.throws(() => parseCall({ service: "shell", method, input: {} }));
  }
  assert.throws(() =>
    parseCall({ service: "engine", method: "request", input: { type: "tasks" }, selected: "foo" }),
  );
  assert.throws(() => parseEvent({ service: "shell", event: { type: "eval" } }));
  const call = parseCall({ service: "engine", method: "request", input: { type: "tasks" } });
  assert.throws(() => parseResult(call, { ok: true, value: { type: "agents", agents: [] } }));
  assert.throws(() => parseResult(call, { ok: false, code: "do not leak strings" }));
  assert.deepEqual(
    await respond(call, async () => {
      throw new Error("private content");
    }),
    { ok: false, code: "operation_failed" },
  );
  assert.equal(errorCode(new ServiceError("conflict")), "conflict");
  const events: string[] = [];
  const off = client.shell.subscribe((event) => events.push(event.type));
  const push = { service: "shell", event: { type: "go", to: "board" } };
  receive(push);
  off();
  receive(push);
  assert.deepEqual(events, ["go"]);
});

test("settings survive concurrent writes, reject invalid changes and preserve damaged originals", async (t) => {
  const dir = await temp(t);
  const file = join(dir, "settings.json");
  await writeFile(file, '{"theme":"dark"}');
  const service = await createSettings(dir);
  const events: string[] = [];
  const off = service.subscribe(({ settings }) => events.push(settings.theme ?? ""));
  await Promise.all([
    service.handlers.set({ theme: "light" }),
    service.handlers.set({ keepAwake: false }),
  ]);
  await assert.rejects(service.handlers.set({ theme: "red" }));
  await assert.rejects(service.handlers.set({ gitPath: "from-renderer" }));
  off();
  await service.close();
  assert.deepEqual(events, ["light", "light"]);
  const reopened = await createSettings(dir);
  const value = await reopened.handlers.get({});
  assert.equal(value.theme, "light");
  assert.equal(value.keepAwake, false);
  await reopened.close();
  await writeFile(file, "{bad");
  assert.equal((await (await createSettings(dir)).handlers.get({})).theme, "system");
  const backup = (await readdir(dir)).find((name) => name.startsWith("settings.json.bad-"));
  assert.ok(backup);
  assert.equal(await readFile(join(dir, backup), "utf8"), "{bad");
  assert.equal(JSON.parse(await readFile(file, "utf8")).theme, "system");
});

test("daily logs expire and export only known events", async (t) => {
  const dir = await temp(t);
  const log = new LocalLog(dir);
  const now = Date.now();
  await log.write("stop", now - 7 * 86400000);
  await log.write("start", now - 6 * 86400000);
  await log.write("engine_ready", now);
  await log.rejected(
    { service: "engine", method: "request", input: { text: "private" } },
    new ServiceError("folder_changed", "private"),
  );
  await log.rejected({ service: "shell", method: "secret" }, "private");
  await log.rejected(
    { service: "shell", method: "openFile" },
    new ServiceError("new_safe_code", "secret"),
  );
  for (const err of [
    new Error("raw_message"),
    new ServiceError("EXCEPTION"),
    new ServiceError("data123"),
    new ServiceError("e".repeat(41)),
  ]) {
    await log.rejected({ service: "shell", method: "openFile" }, err);
  }
  await log.engineExit(-42);
  const files = await readdir(join(dir, "logs"));
  assert.equal(files.length, 2);
  await writeFile(
    join(dir, "logs", files.sort()[0] as string),
    `Bearer secret\r\n${new Date().toISOString()} stop sk-example`,
  );
  const dest = join(dir, "export.txt");
  await log.export(dest);
  const output = await readFile(dest, "utf8");
  assert.match(output, /engine_ready/);
  assert.match(output, /ipc_rejected engine\.request folder_changed/);
  assert.match(output, /ipc_rejected unknown\.unknown operation_failed/);
  assert.match(output, /shell\.openFile new_safe_code/);
  assert.equal(output.match(/shell\.openFile operation_failed/g)?.length, 4);
  assert.match(output, /engine_exit -42/);
  assert.doesNotMatch(output, /secret|sk-|stop|Bearer|private/);
  for (const extra of [
    "engine_exit 1 private",
    "ipc_rejected shell.openFile private-text",
    "ipc_rejected secret.get cancelled",
  ]) {
    assert.equal(cleanLog([new Date().toISOString(), extra].join(" ")), "");
  }
});

test("folder grants do not include other roots, host files, executables, links or streams", async (t) => {
  const dir = await temp(t);
  const project = join(dir, "项目");
  const data = join(dir, "数据");
  await mkdir(project);
  await mkdir(data);
  assert.equal(await selectedFolder(project, data), project);
  await assert.rejects(selectedFolder(dir, data));
  await assert.rejects(selectedFolder(data, data));
  await writeFile(join(project, "说明.txt"), "ok");
  assert.equal((await fileTarget(project, "说明.txt", "default")).action, "default");
  assert.equal((await fileTarget(project, "说明.txt", "editor")).action, "editor");
  for (const ext of ["docx", "xlsx", "PPTX", "rtf", "html", "htm", "mp3", "wav", "mp4"]) {
    const name = `文件.${ext}`;
    await writeFile(join(project, name), "");
    assert.equal((await fileTarget(project, name, "default")).action, "default");
    assert.equal((await fileTarget(project, name, "editor")).action, "folder");
  }
  for (const name of [
    "s.ExE",
    "go.cmd",
    "do.ps1",
    "target.lnk",
    "url.url",
    "macro.docm",
    "macro.XLSM",
    "macro.pptm",
    "tool.xlam",
    "web.hta",
    "batch.bat",
    "script.vbs",
    "file.app",
    "x.command",
    "run",
    "alias.desktop",
  ]) {
    await writeFile(join(project, name), "");
    assert.equal((await fileTarget(project, name, "default")).action, "folder");
    assert.equal((await fileTarget(project, name, "editor")).action, "folder");
  }
  if (process.platform !== "win32") {
    await chmod(join(project, "说明.txt"), 0o755);
    assert.equal((await fileTarget(project, "说明.txt", "default")).action, "folder");
  }
  await link(join(project, "说明.txt"), join(data, "private.txt"));
  await assert.rejects(fileTarget(project, "说明.txt", "default"));
  await symlink(data, join(project, "outside"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(fileTarget(project, "outside/private.txt", "default"));
  for (const path of [
    "../a",
    "/tmp/a",
    "..\\a",
    "x//y",
    "CON.txt",
    "x/foo.exe. ",
    "c:foo",
    "C:\\foo",
    "abc:stream",
    "\\\\host\\a",
    "a/../b",
    "file\0",
  ]) {
    assert.throws(() => relativeFile(path));
    assert.throws(() => saveName(path, "txt"));
  }
  assert.equal(saveName("结果", "txt"), "结果.txt");
  assert.throws(() => saveName("x", "../abc"));
});

test("only HTTP(S) addresses and private development profiles", () => {
  for (const url of [
    "javascript:alert(1)",
    "file:///a",
    "data:text/html,hi",
    "custom://a",
    "http:evil",
    "https://x:y@a",
    "http://a\\b",
    "https://a\nb",
  ]) {
    assert.throws(() => webAddress(url));
  }
  assert.equal(webAddress("http://localhost:3000"), "http://localhost:3000/");
  assert.throws(() => devDirectory("app", "../x"));
  assert.equal(childEnvironment("dev").HOME, "dev");
  assert.equal(childEnvironment("dev").NODE_OPTIONS, undefined);
});

test("only a native grant allows canonical Windows shares", () => {
  const share = "\\\\服务器\\共享\\文档";
  assert.equal(localPath("Z:\\文档", false, "win32"), "Z:\\文档");
  assert.equal(localPath(share, true, "win32"), share);
  assert.throws(() => localPath(share, false, "win32"));
  for (const name of [
    "//host/share",
    "\\\\?\\C:\\docs",
    "\\\\.\\share",
    "\\\\a",
    "\\\\a\\b:stream",
    "C:\\..\\project",
    "\\\\a\\b\\..\\c",
    "C:/folder",
  ]) {
    assert.throws(() => localPath(name, true, "win32"));
  }
});
test("engine and adapter get distinct temporary homes and only the adapter runs as Node", () => {
  const engine = engineEnvironment("engine");
  const agent = adapterEnvironment("agent");
  assert.equal(engine.HOME, "engine");
  assert.equal(engine.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(agent.USERPROFILE, "agent");
  assert.equal(agent.ELECTRON_RUN_AS_NODE, "1");
  for (const env of [engine, agent]) {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NODE_OPTIONS"])
      assert.equal(env[key], undefined);
  }
});

test("only subresources of a web preview may use WebSockets, data or blobs", () => {
  for (const url of [
    "ws://localhost:3000",
    "wss://localhost",
    "data:text/plain,test",
    "blob:https://example.test/id",
  ]) {
    assert.equal(previewRequest(url, "mainFrame"), false);
    assert.equal(previewRequest(url, "subFrame"), false);
    assert.equal(previewRequest(url, "other"), true);
  }
  for (const resource of ["mainFrame", "subFrame", "script", "image", "webSocket"]) {
    assert.equal(previewRequest("https://example.test/", resource), true);
    assert.equal(previewRequest("file:///etc/hosts", resource), false);
    assert.equal(previewRequest("olivercode://app/index.html", resource), false);
  }
});

test("远程管理只走私密通道，配对信息不进入事件，不能代选启动程序", () => {
  assert.ok(secretCall({ service: "computers", method: "connect" }));
  assert.ok(secretCall({ service: "remote", method: "invite" }));
  assert.throws(() =>
    parseEvent({ service: "remote", event: { type: "changed", code: "private" } }),
  );
  assert.throws(() =>
    parseCall({
      service: "remote",
      method: "enable",
      input: { planId: crypto.randomUUID(), command: "other" },
    }),
  );
  assert.throws(() =>
    parseCall({
      service: "remote",
      method: "decide",
      input: { requestId: crypto.randomUUID(), allow: true, permissions: ["shell"] },
    }),
  );
});
