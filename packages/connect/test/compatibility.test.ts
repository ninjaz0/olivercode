import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ConnectDraft } from "@olivercode/contracts";
import { parseCall } from "../../mcp/src/tools.ts";
import { requestTimeout } from "../src/client.ts";
import { checkDraft } from "../src/config.ts";
import { inputText } from "../src/gateway.ts";
import { createConnect } from "../src/index.ts";
import { baseEnvironment } from "../src/transport.ts";
import { fixture } from "./util.ts";

test("分阶段等待，手动取消慢启动的试连并回收进程", async (t) => {
  assert.equal(requestTimeout("initialize", "local"), 180000);
  assert.equal(requestTimeout("initialize", "url"), 30000);
  assert.equal(requestTimeout("tools/list", "local"), 60000);
  assert.equal(requestTimeout("tools/call", "url"), 600000);
  const { machine, draft, trace } = await fixture(t);
  const service = await createConnect({ ...machine, resolve: async (ctx) => ctx });
  t.after(() => service.close());
  const api = service.handlers;
  const { planId } = await api.preview({ draft: { ...draft, fields: [{ name: "OCFIXTURE" }] } });
  const key = await api.save({ planId, values: [{ name: "OCFIXTURE", value: "wait" }] });
  const probing = assert.rejects(api.probe(key), { code: "cancelled" });
  await t.waitFor(() => assert.ok(existsSync(trace)));
  const pid = Number((await readFile(trace, "utf8")).trim().split(" ")[1]);
  await api.cancelProbe(key);
  await probing;
  assert.throws(() => process.kill(pid, 0));
});
test("普通检索可写 token、密码或 secret。阻止真实凭据、原型键和超过 24 KiB 的输入", () => {
  for (const q of [
    "怎么重置密码",
    "authorization",
    "token password secret",
    "Bearer abc",
    "__proto__",
    "x".repeat(24576 - 8),
  ])
    assert.equal(inputText("{}", { q }), JSON.stringify({ q }));
  for (const q of ["Bearer abcdefghijklmnopqrstuvwxyz", "ghp_demo12345", "x".repeat(24576 - 7)])
    assert.throws(() => inputText("{}", { q }), { code: "connect_input" });
  const bad = JSON.parse('{"x":{"__proto__":1}}');
  assert.throws(() => inputText("{}", bad));
  assert.equal(
    parseCall({ name: "tool_call", arguments: { id: "x", input: bad } }, "write", {
      gateway: true,
    }),
    undefined,
  );
});
test("启动器只继承基础环境和没有凭据的代理", async (t) => {
  const { machine, dir } = await fixture(t);
  const variables = {
    HOME: dir,
    USER: "tester",
    SHELL: "/bin/sh",
    LOGNAME: "tester",
    LANG: "zh_CN",
    LC_ALL: "C",
    TMPDIR: dir,
    HTTP_PROXY: "http://user:pass@proxy.invalid",
    NO_PROXY: "localhost,127.0.0.1",
    https_proxy: "http://proxy.invalid:8080",
    OTHER_KEY: "other",
    PATH: "bad",
    USERPROFILE: dir,
    APPDATA: dir,
    LOCALAPPDATA: dir,
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Test",
    TEMP: dir,
    TMP: dir,
    COMSPEC: "cmd.exe",
    PATHEXT: ".EXE;.CMD",
    SYSTEMDRIVE: "C:",
    PROGRAMDATA: "data",
    PROGRAMFILES: "files",
    "ProgramFiles(x86)": "x86",
    USERNAME: "tester",
    PROCESSOR_ARCHITECTURE: "AMD64",
  };
  const posix = baseEnvironment(
    { ...machine, system: { ...machine.system, platform: "linux" }, variables },
    "safe",
  );
  assert.deepEqual(posix, {
    PATH: "safe",
    HOME: dir,
    USER: "tester",
    SHELL: "/bin/sh",
    LOGNAME: "tester",
    LANG: "zh_CN",
    LC_ALL: "C",
    TMPDIR: dir,
    NO_PROXY: variables.NO_PROXY,
    https_proxy: variables.https_proxy,
  });
  const windows = baseEnvironment(
    {
      ...machine,
      system: { ...machine.system, platform: "win32", systemRoot: "C:\\Windows" },
      variables,
    },
    "safe",
  );
  for (const k of [
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "TEMP",
    "TMP",
    "ComSpec",
    "PATHEXT",
    "SystemDrive",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "USERNAME",
    "PROCESSOR_ARCHITECTURE",
  ])
    assert.ok(windows[k], k);
  assert.equal(windows.HTTP_PROXY, undefined);
  assert.equal(windows.OTHER_KEY, undefined);
});
test("无关日志和反向请求不影响清单，短值不遮盖，长说明截断，超大结构只跳过该项", async (t) => {
  const { machine, draft, trace } = await fixture(t);
  const service = await createConnect({ ...machine, resolve: async (ctx) => ctx });
  t.after(() => service.close());
  const api = service.handlers;
  const values = ["mixed", "1", "true", "info"].map((value, i) => ({
    name: i ? `FLAG${i}` : "OCFIXTURE",
    value,
  }));
  const { planId } = await api.preview({
    draft: { ...draft, fields: values.map(({ name }) => ({ name })) },
  });
  const key = await api.save({ planId, values });
  const result = await api.probe(key);
  assert.equal(result.skipped, 1);
  assert.equal(result.tools.length, 1);
  assert.equal(result.tools[0]?.name, "info1");
  assert.equal(result.tools[0]?.description.length, 4096);
  assert.ok(result.tools[0]?.description.startsWith("true info 1"));
  const logs = await readFile(trace, "utf8");
  assert.match(logs, /"id":"ping","result":\{\}/);
  assert.match(logs, /"id":"roots\/list","error":\{"code":-32601/);
  await api.accept({ ...key, reviewId: result.reviewId });
  assert.equal((await api.status({})).servers[0]?.skipped, 1);
});
test("兼容常用请求头和远程启动参数，保留传输头及私密值边界", async (t) => {
  const { draft } = await fixture(t);
  const remote: ConnectDraft = {
    ...draft,
    target: { kind: "url", url: "https://example.test/mcp" },
  };
  for (const name of ["CONTEXT7_API_KEY", "X-Token", "Authorization"])
    checkDraft({ ...remote, fields: [{ name }] });
  for (const name of [
    "Host",
    "cookie",
    "ORIGIN",
    "referer",
    "content-length",
    "accept-encoding",
    "connection",
    "transfer-encoding",
    "te",
    "upgrade",
    "mcp-session-id",
    "proxy-authorization",
    "Sec-WebSocket-Key",
    "User-Agent",
  ])
    assert.throws(() => checkDraft({ ...remote, fields: [{ name }] }));
  const check = (args: string[]) =>
    checkDraft({ ...draft, target: { kind: "local", command: "npx", args } });
  check(["-y", "mcp-remote", "https://example.test/mcp", "--token-count", "12"]);
  for (const args of [
    ["--api-key=demo"],
    ["--token", "demo"],
    ["https://me:pass@example.test/mcp"],
    ["https://example.test/?token=abc"],
    ["ghp_fakeabcd"],
  ])
    assert.throws(() => check(args), { code: "connect_secret_argument" });
});
