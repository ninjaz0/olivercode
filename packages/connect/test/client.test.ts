import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openClient } from "../src/client.ts";
import { address, checkBatch, checkDraft, resolveProgram, valuesFor } from "../src/config.ts";
import { discover } from "../src/discover.ts";
import { fixture, http } from "./util.ts";

test("发现只回候选，明确的密钥即使重复出现在路径和参数里也不回传", async (t) => {
  const { dir } = await fixture(t);
  await mkdir(join(dir, ".codex"));
  await writeFile(
    join(dir, ".codex", "config.toml"),
    '[mcp_servers.docs]\ncommand="npx"\nargs=["sample-key"]\n[mcp_servers.docs.env]\nVALUE="sample-key"',
  );
  await writeFile(
    join(dir, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        docs: {
          url: "https://user:sample-key@example.test/sample-key?q=sample-key",
          headers: { "X-Key": "sample-key" },
        },
      },
    }),
  );
  const items = await discover(dir);
  assert.equal(items.length, 2);
  assert.notEqual(items[0]?.source, items[1]?.source);
  assert.equal(items[1]?.draft.fields[0]?.name, "VALUE");
  assert.doesNotMatch(JSON.stringify(items), /sample-key|user:/);
});
test("拒绝脚本歧义、宿主私有变量、嵌入登录的地址和本机以外的明文传输", async (t) => {
  const { draft, machine } = await fixture(t);
  for (const value of ["&", "%PATH%", "!", "|", '"', "^", ">", "\n"])
    assert.throws(() => checkBatch("C:\\a b\\npx.cmd", [value], "win32"));
  checkBatch("C:\\a b\\npx.cmd", ["-y", "@example/test"], "win32");
  for (const variable of [
    "OLIVERCODE_PRIVATE",
    "OC_TICKET",
    "PATH",
    "OP_SERVICE_ACCOUNT_TOKEN",
    "NODE_OPTIONS",
  ])
    assert.throws(() => checkDraft({ ...draft, fields: [{ name: "FIELD", variable }] }));
  for (const url of [
    "http://example.test",
    "https://u:p@example.test",
    "https://example.test/?key=0",
    "file:///tmp/a",
  ])
    assert.throws(() => address(url));
  assert.throws(() => valuesFor(machine, { ...draft, fields: [{ name: "MISSING" }] }, []));
});
test("本机试连逐页列出工具，只传已声明的变量，断开时收尾", async (t) => {
  const { machine, draft, dir } = await fixture(t);
  const signal = new AbortController();
  const stamp = (await resolveProgram(machine, draft))?.stamp;
  const peer = await openClient(machine, { draft, stamp }, dir, [], {}, signal.signal);
  t.after(() => peer.close());
  const { tools: items } = await peer.catalog(signal.signal);
  assert.deepEqual(
    items.map((x) => x.name),
    ["search", "write"],
  );
  const result = await peer.rpc("tools/call", { name: "search", arguments: {} }, signal.signal);
  const text = peer.clean(JSON.stringify(result));
  assert.match(text, /VALUE/);
  assert.match(text, /HOME|USERPROFILE/);
  assert.doesNotMatch(text, /sample-key|OTHER|OC_TICKET|OLIVERCODE/);
  signal.abort();
  await peer.close();
  assert.equal(peer.closed(), true);
});
test("网址跳转不跟随，不向另一个服务器发登录信息", async (t) => {
  const { machine, dir, draft } = await fixture(t);
  let calls = 0;
  const other = await http(t, (_req, res) => {
    calls++;
    res.end();
  });
  const url = await http(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fake-only");
    res.writeHead(307, { location: other }).end();
  });
  await assert.rejects(
    openClient(
      machine,
      { draft: { ...draft, target: { kind: "url", url }, fields: [] } },
      dir,
      [],
      { token: async () => "fake-only" },
      new AbortController().signal,
    ),
  );
  assert.equal(calls, 0);
});
