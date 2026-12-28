import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ConnectApi } from "@olivercode/contracts";
import { checkDraft } from "../src/config.ts";
import { discover } from "../src/discover.ts";
import { createConnect } from "../src/index.ts";
import { fixture, http } from "./util.ts";

test("从样例目录保留常用启动器、安全参数和路径，只标记待填的变量", async (t) => {
  const { dir } = await fixture(t);
  const long = "abcdefghijklmnopqrstUvW123456789";
  const command = ["uv", "bun", "deno", "pnpm", "docker", "npx", "uvx", "node"];
  const args = [
    "-y",
    "mcp-remote",
    "https://docs.test/v2/mcp",
    "--token",
    "short-123",
    "--api-key=private",
    "ghp_fake_key",
    long,
    "--search",
    "token",
  ];
  const mcpServers = Object.fromEntries(
    command.map((name, i) => [
      name,
      {
        command: i % 2 ? `C:\\Apps\\${name}.exe` : `/usr/local/bin/${name}`,
        args,
        env: { DOCS_KEY: "unseen" },
      },
    ]),
  );
  await mkdir(join(dir, ".cursor"));
  await writeFile(join(dir, ".cursor", "mcp.json"), JSON.stringify({ mcpServers }));
  const items = ConnectApi.methods.discover.output.parse(await discover(dir));
  assert.equal(items.length, command.length);
  assert.doesNotMatch(
    JSON.stringify(items),
    /short-123|=private|ghp_fake|abcdefghijk|unseen|Apps|usr/,
  );
  for (const [i, item] of items.entries()) {
    assert.deepEqual(item.draft.target, {
      kind: "local",
      command: command[i] + (i % 2 ? ".exe" : ""),
      args: [...args.slice(0, 3), "--search", "token"],
    });
    assert.deepEqual(item.privateNames, ["TOKEN", "API_KEY", "PRIVATE_VALUE", "PRIVATE_VALUE_2"]);
    assert.deepEqual(
      item.draft.fields.map((f) => f.name),
      ["DOCS_KEY", ...(item.privateNames ?? [])],
    );
    assert.equal(item.incomplete, true);
    checkDraft(item.draft);
  }
});

test("网址片段保留到最后才填，密钥不存入候选或被当成请求头", async (t) => {
  const { dir, machine } = await fixture(t);
  const seen: string[] = [];
  const origin = await http(t, async (req, res) => {
    assert.equal(req.headers.mcp_path_1, undefined);
    assert.equal(req.headers.mcp_path_2, undefined);
    seen.push(req.url ?? "");
    let text = "";
    for await (const chunk of req) text += chunk;
    const { id, method, params } = JSON.parse(text);
    if (!id) return res.writeHead(202).end();
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result:
          method === "initialize" ? { protocolVersion: params.protocolVersion } : { tools: [] },
      }),
    );
  });
  const from = `${origin}/v2/%67hp_fake_one/keep/abcdefghijklmnopqrst1234/mcp?key=omitted`;
  await writeFile(
    join(dir, ".claude.json"),
    JSON.stringify({
      mcpServers: { example: { url: from }, simple: { url: `${origin}/tools/v1/mcp` } },
    }),
  );
  const [masked, safe] = await discover(dir);
  assert.ok(masked && safe);
  assert.doesNotMatch(JSON.stringify(masked), /fake_one|abcdefghijkl|omitted/);
  assert.deepEqual(masked.draft.target, {
    kind: "url",
    url: `${origin}/v2/{MCP_PATH_1}/keep/{MCP_PATH_2}/mcp`,
  });
  assert.deepEqual(masked.privateNames, ["MCP_PATH_1", "MCP_PATH_2"]);
  assert.deepEqual(safe.draft.target, { kind: "url", url: `${origin}/tools/v1/mcp` });
  assert.equal(safe.incomplete, false);
  const service = await createConnect({ ...machine, resolve: async (x) => x });
  t.after(() => service.close());
  const api = service.handlers;
  const { planId } = await api.preview({ draft: masked.draft });
  assert.deepEqual(seen, []);
  const key = await api.save({
    planId,
    values: [
      { name: "MCP_PATH_1", value: "first/here" },
      { name: "MCP_PATH_2", value: "second" },
    ],
  });
  assert.deepEqual(seen, []);
  await api.probe(key);
  assert.equal(seen.length, 3);
  assert.ok(seen.every((path) => path === "/v2/first%2Fhere/keep/second/mcp"));
  assert.doesNotMatch(JSON.stringify(await api.status({})), /first|second/);
  assert.throws(() => checkDraft({ ...masked.draft, fields: [] }), /connect_field/);
  assert.throws(() => checkDraft({ ...masked.draft, target: safe.draft.target }), /connect_field/);
});
