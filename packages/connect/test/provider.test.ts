import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { address } from "../src/config.ts";
import { createConnect } from "../src/index.ts";
import { destination, publicAddress } from "../src/network.ts";
import { fixture, http } from "./util.ts";

async function setup(t: TestContext, mode = "normal") {
  const { dir, draft, machine } = await fixture(t);
  const service = await createConnect({ ...machine, resolve: async (x) => x });
  t.after(() => service.close());
  const api = service.handlers;
  const log: string[] = [];
  let redirects: string[] = [];
  let revoked = false;
  const tokens: URLSearchParams[] = [];
  const issuer = await http(t, async (req, res) => {
    log.push(req.url ?? "");
    let text = "";
    for await (const chunk of req) text += chunk;
    if (req.url === "/register") {
      if (mode === "denied") return res.writeHead(403).end();
      const sent = JSON.parse(text);
      assert.equal(sent.token_endpoint_auth_method, "none");
      assert.deepEqual(sent.response_types, ["code"]);
      redirects = sent.redirect_uris;
      return res
        .writeHead(201)
        .end(JSON.stringify({ client_id: "generated-fake-id", redirect_uris: redirects }));
    }
    if (req.url === "/token") {
      const form = new URLSearchParams(text);
      tokens.push(form);
      const refresh = form.get("grant_type") === "refresh_token";
      return res.end(
        JSON.stringify({
          token_type: "bearer",
          access_token: refresh ? "fake-2" : "fake-1",
          refresh_token: "fake-renew",
          expires_in: refresh ? 3600 : 1,
        }),
      );
    }
    if (mode === "openid" && req.url === "/.well-known/oauth-authorization-server")
      return res.writeHead(404).end();
    if (
      req.url !== "/.well-known/oauth-authorization-server" &&
      req.url !== "/.well-known/openid-configuration"
    )
      return res.writeHead(404).end();
    res.end(
      JSON.stringify({
        issuer: mode === "issuer" ? `${issuer}/different` : issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: mode === "openid" ? undefined : `${issuer}/register`,
        code_challenge_methods_supported: mode === "plain" ? ["plain"] : ["S256"],
      }),
    );
  });
  const origin = await http(t, async (req, res) => {
    log.push(req.url ?? "");
    if (req.url === "/mcp") {
      let text = "";
      for await (const chunk of req) text += chunk;
      if (!req.headers.authorization || revoked) {
        if (mode !== "openid")
          res.setHeader(
            "WWW-Authenticate",
            `Bearer resource_metadata="${origin}/resource", scope="read"`,
          );
        return res.writeHead(401).end();
      }
      assert.equal(req.headers.authorization, "Bearer fake-2");
      const { id, method, params } = JSON.parse(text);
      if (!id) return res.writeHead(202).end();
      return res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result:
            method === "initialize"
              ? { protocolVersion: params.protocolVersion }
              : { tools: [{ name: "search", inputSchema: { type: "object" } }] },
        }),
      );
    }
    if (req.url === "/.well-known/oauth-protected-resource/mcp") return res.writeHead(404).end();
    if (req.url === "/resource" || req.url === "/.well-known/oauth-protected-resource") {
      assert.equal(req.headers.authorization, undefined);
      if (mode === "redirect")
        return res.writeHead(302, { location: `${issuer}/unexpected` }).end();
      if (mode === "large") return res.end("x".repeat(65537));
      return res.end(
        JSON.stringify({
          resource: `${mode === "resource" ? issuer : origin}/mcp`,
          authorization_servers: [mode === "private" ? "https://127.0.0.2" : issuer],
        }),
      );
    }
    res.writeHead(404).end();
  });
  const { planId } = await api.preview({
    draft: { ...draft, target: { kind: "url", url: `${origin}/mcp` }, fields: [] },
  });
  const key = await api.save({ planId, values: [] });
  const status = async () => (await api.status({})).servers[0];
  const login = async (clientId?: string) => {
    const { browser } = await api.login({ ...key, expectedSite: issuer, clientId });
    const url = new URL(browser ?? "");
    assert.equal(url.origin, issuer);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("client_id"), clientId ?? "generated-fake-id");
    assert.equal(url.searchParams.get("resource"), `${origin}/mcp`);
    const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
    assert.equal(callback.hostname, "127.0.0.1");
    if (!clientId) assert.deepEqual(redirects, [callback.href]);
    callback.search = new URLSearchParams({
      state: url.searchParams.get("state") ?? "",
      code: "fake-code",
      iss: issuer,
    }).toString();
    const result = await fetch(callback);
    assert.equal(result.status, 200);
    await result.text();
    await t.waitFor(async () => assert.equal((await status())?.login, "signedIn"), {
      timeout: 3000,
    });
  };
  return {
    api,
    key,
    issuer,
    origin,
    status,
    log,
    login,
    tokens,
    revoke: () => {
      revoked = true;
    },
    file: join(dir, "connect.json"),
  };
}
test("跨站授权先核对网站，再登记回环、登录、刷新、调用并处理收回", async (t) => {
  const f = await setup(t);
  await assert.rejects(f.api.probe(f.key), /login_required/);
  assert.equal((await f.status())?.loginSite, f.issuer);
  await assert.rejects(f.api.login(f.key), /connect_address/);
  await assert.rejects(f.api.login({ ...f.key, expectedSite: f.origin }), /connect_address/);
  assert.ok(!f.log.includes("/register"));
  await f.login();
  const result = await f.api.probe(f.key);
  assert.equal(result.tools[0]?.name, "search");
  assert.deepEqual(
    f.tokens.map((x) => x.get("grant_type")),
    ["authorization_code", "refresh_token"],
  );
  assert.ok(
    f.tokens.every(
      (x) => x.get("client_id") === "generated-fake-id" && x.get("resource") === `${f.origin}/mcp`,
    ),
  );
  for (const text of [await readFile(f.file, "utf8"), JSON.stringify(await f.status())])
    assert.doesNotMatch(text, /generated-fake-id|fake-1|fake-2|fake-renew|fake-code/);
  f.revoke();
  await assert.rejects(f.api.probe(f.key), /login_required/);
  assert.equal((await f.status())?.login, "revoked");
  assert.doesNotMatch(await readFile(f.file, "utf8"), /"registration":/);
});
for (const mode of ["openid", "denied"])
  test(`不支持登记或拒绝登记时可只填应用编号 · ${mode}`, async (t) => {
    const f = await setup(t, mode);
    await assert.rejects(f.api.probe(f.key), /login_required/);
    if (mode === "denied")
      assert.deepEqual(await f.api.login({ ...f.key, expectedSite: f.issuer }), {});
    else assert.ok(f.log.includes("/.well-known/openid-configuration"));
    assert.equal((await f.status())?.needsClient, true);
    await f.login("manual-id");
    await f.api.probe(f.key);
    assert.equal(f.tokens[0]?.get("client_id"), "manual-id");
    assert.doesNotMatch(await readFile(f.file, "utf8"), /manual-id/);
  });
for (const mode of ["resource", "issuer", "plain", "redirect", "private", "large"])
  test(`拒绝异常的登录发现 · ${mode}`, async (t) => {
    const f = await setup(t, mode);
    await assert.rejects(f.api.probe(f.key));
    assert.equal((await f.status())?.login, "none");
    assert.ok(!f.log.includes("/unexpected") && !f.log.includes("/register"));
  });
test("拒绝非公网、混合 DNS 回答和自动引向回环的地址", async () => {
  for (const ip of [
    "::1",
    "::ffff:127.0.0.1",
    "fd12:3456::1",
    "fe80::1",
    "2001:db8::1",
    "127.1.2.3",
    "169.254.169.254",
    "10.0.0.1",
    "192.168.0.1",
    "100.64.0.1",
    "172.31.1.1",
    "224.0.0.1",
  ])
    assert.equal(publicAddress(ip), false, ip);
  const root = new URL("https://example.test");
  const signal = AbortSignal.timeout(500);
  const other = new URL("https://login.example.test/token");
  const answers = (table: Record<string, string[]>) => async (host: string) =>
    (table[host] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  // A public tool must not lead the app into the user's own network.
  await assert.rejects(
    destination(
      other,
      root,
      signal,
      answers({ "example.test": ["8.8.8.8"], "login.example.test": ["8.8.4.4", "10.1.1.1"] }),
    ),
    /connect_address/,
  );
  await assert.rejects(destination(new URL("http://127.0.0.1"), root, signal), /connect_address/);
  await assert.rejects(
    destination(new URL("http://192.168.1.9"), root, signal, answers({})),
    /connect_address/,
  );
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
});
test("开着代理、公司内网和本机的工具都能连", async () => {
  const signal = AbortSignal.timeout(500);
  const answers = (table: Record<string, string[]>) => async (host: string) =>
    (table[host] ?? [host]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  // Clash and sing-box answer every name with a placeholder of their own.
  const proxied = answers({ "mcp.example.com": ["198.18.0.7"], "auth.example.com": ["fc00::12"] });
  const root = new URL("https://mcp.example.com/mcp");
  assert.equal((await destination(root, root, signal, proxied)).address, "198.18.0.7");
  assert.equal(
    (await destination(new URL("https://auth.example.com/token"), root, signal, proxied)).address,
    "fc00::12",
  );
  const inside = answers({ "mcp.corp.test": ["10.2.3.4"], "sso.corp.test": ["10.2.3.5"] });
  const company = new URL("https://mcp.corp.test/mcp");
  assert.equal((await destination(company, company, signal, inside)).address, "10.2.3.4");
  assert.equal(
    (await destination(new URL("https://sso.corp.test/token"), company, signal, inside)).address,
    "10.2.3.5",
  );
  for (const raw of ["http://localhost:3000/mcp", "http://192.168.1.9:8080/mcp"]) {
    const url = address(raw);
    assert.ok(await destination(url, url, signal, answers({ localhost: ["::1"] })));
  }
  for (const raw of ["http://example.com/mcp", "http://10.evil.example/mcp"])
    assert.throws(() => address(raw), /connect_address/);
});
