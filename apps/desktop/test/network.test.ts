import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, get, request, setGlobalProxyFromEnv } from "node:http";
import { type Server, createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { parseProxy } from "@olivercode/contracts";
import { pinnedConnection } from "../../../packages/launcher/pinned.ts";
import {
  configureNetwork,
  networkEnvironment,
  relayEnvironment,
  terminalEnvironment,
} from "../../../packages/launcher/proxy.ts";
import { memoryVault } from "../../../packages/setup/src/secrets.ts";
import { dial } from "../src/network/dial.ts";
import { networkService } from "../src/network/index.ts";
import { relay } from "../src/network/relay.ts";
import { bypass, isLocal, label, pac, routes } from "../src/network/routes.ts";
import { secretCall } from "../src/wire.ts";

async function listen(t: TestContext, server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  t.after(() => {
    server.close();
  });
  return `127.0.0.1:${address.port}`;
}
const system = { mode: "system" } as const;
const publicDns = async () => ["203.0.113.8"];
test("代理格式、优先级、本机地址、系统不可用和有序 PAC 后备", async () => {
  for (const url of [
    "",
    "http://:1",
    "file:///test",
    "https://host.invalid:0",
    "x:65536",
    "http://a:1/path",
    "abc:9?pwd",
    "socks://x:bad",
    "a:2#",
    "a:b%ff@c:9",
  ])
    assert.equal(parseProxy(url), undefined, url);
  assert.equal(parseProxy("127.0.0.1:7890")?.host, "127.0.0.1:7890");
  assert.equal(label(parseProxy("socks5://a:p%40ss@[::1]:9876")), "socks5://[::1]:9876");
  assert.deepEqual(pac("PROXY a:1; HTTPS b:2; SOCKS5 c:3; SOCKS d:4; DIRECT").map(label), [
    "http://a:1",
    "https://b:2",
    "socks5://c:3",
    "socks4://d:4",
    "直连",
  ]);
  for (const host of [
    "localhost",
    "foo.localhost",
    "10.10.1.1",
    "192.168.1.1",
    "172.31.255.255",
    "127.9.1.2",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "fd00:ab::1",
    "box.lan",
    "printer",
  ])
    assert(isLocal(host), host);
  assert(!isLocal("172.32.0.1"));
  assert(bypass("a.example.net", 443, ".example.net:443"));
  assert(!bypass("a.example.net", 80, ".example.net:443"));
  assert(bypass("203.0.113.3", 443, "203.0.113.0/24"));
  let calls = 0;
  const pick = routes(
    async () => {
      calls++;
      return "DIRECT";
    },
    { HTTPS_PROXY: "http://old:8000", https_proxy: "http://new:7890", NO_PROXY: ".except.test" },
    async (host) => (host.startsWith("lan.") ? ["192.168.0.8"] : publicDns()),
  );
  for (const host of ["localhost", "127.0.0.1", "[::1]", "lan.example", "www.except.test"])
    assert.deepEqual(await pick(new URL(`https://${host}`), system), [undefined]);
  assert.equal(
    label(
      (
        await pick(new URL("https://remote.test"), {
          mode: "manual",
          proxy: new URL("http://manual"),
        })
      )[0],
    ),
    "http://new:7890",
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await routes(
      async () => {
        throw new Error();
      },
      {},
      publicDns,
    )(new URL("https://test.invalid"), system),
    [undefined],
  );
});
test("不同程序保留原有变量，新的程序拿到新设置", () => {
  const state = {
    direct: false,
    idle: false,
    inherited: { HTTPS_PROXY: "http://host:2", NO_PROXY: "internal.test" },
    relay: "http://oc:test@127.0.0.1:12000",
  };
  const old = networkEnvironment({ HTTP_PROXY: "http://env:99", NO_PROXY: "own.test" }, state);
  assert.equal(old.HTTP_PROXY, "http://env:99");
  assert.equal(old.https_proxy, state.inherited.HTTPS_PROXY);
  for (const value of ["localhost", "127.0.0.1", "::1", "10.0.0.0/8", "internal.test", "own.test"])
    assert(old.no_proxy?.split(",").includes(value));
  assert.equal(old.NODE_USE_ENV_PROXY, "1");
  assert.equal(networkEnvironment({}, state).HTTP_PROXY, state.relay);
  state.direct = true;
  assert.equal(networkEnvironment({}, state).HTTP_PROXY, undefined);
  assert.equal(old.HTTP_PROXY, "http://env:99");
  // Programs that cannot speak SOCKS get the HTTP hop, and ALL_PROXY stays as it was.
  const socks = networkEnvironment({ ALL_PROXY: "socks5://127.0.0.1:1080" }, state);
  assert.equal(socks.HTTP_PROXY, state.relay);
  assert.equal(socks.ALL_PROXY, "socks5://127.0.0.1:1080");
});
test("没有代理时终端不带代理变量，开了代理后新终端才带", async (t) => {
  t.after(() => configureNetwork());
  const dir = await mkdtemp(join(tmpdir(), "network-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let answer = "DIRECT";
  let told = Promise.withResolvers<{ direct: boolean; idle: boolean }>();
  const network = await networkService(
    dir,
    memoryVault(),
    async () => answer,
    {},
    (state) => told.resolve(state),
  );
  t.after(() => network.close());
  assert.deepEqual(await told.promise, { direct: false, idle: true });
  configureNetwork(network.defaults());
  assert.deepEqual(terminalEnvironment({ HOME: "/x" }), { HOME: "/x" });
  // An AI keeps running while the user turns a proxy on.
  assert.equal(networkEnvironment({}).HTTPS_PROXY, network.defaults().relay);
  answer = "PROXY 127.0.0.1:7890";
  told = Promise.withResolvers();
  await network.handlers.setProxy({ mode: "system" });
  assert.deepEqual(await told.promise, { direct: false, idle: false });
  configureNetwork(network.defaults());
  assert.equal(terminalEnvironment({}).HTTPS_PROXY, network.defaults().relay);
});
test("只点试一下才测试固定官网，密钥走私密通道，普通文件不含地址或凭据", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "network-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = memoryVault();
  const hits: string[] = [];
  const network = await networkService(
    dir,
    vault,
    async () => "DIRECT",
    {},
    undefined,
    async (url) => {
      hits.push(url.href);
      return { site: url.host, route: "直连", ms: 3, result: "ok" };
    },
  );
  t.after(() => network.close());
  const { getProxy, setProxy, testProxy } = network.handlers;
  assert.equal((await getProxy({})).mode, "system");
  for (const method of ["setProxy", "testProxy"]) assert(secretCall({ service: "shell", method }));
  const saved = await setProxy({ mode: "manual", address: "http://person:secret@mock.test:80" });
  assert.equal(saved.storage, "memory");
  assert.equal(saved.address, "http://mock.test");
  assert.doesNotMatch(
    await readFile(join(dir, "network.json"), "utf8"),
    /person|secret|mock\.test/,
  );
  assert.deepEqual(hits, []);
  await testProxy({ mode: "manual", sites: ["claude", "copilot"] });
  assert.deepEqual(hits, [
    "https://github.com/",
    "https://claude.ai/",
    "https://github.com/features/copilot",
  ]);
  await assert.rejects(setProxy({ mode: "manual", address: "http://foo/secret" }));
  assert.equal((await getProxy({})).address, saved.address);
  await setProxy({ mode: "direct" });
  assert(network.defaults().direct);
});
test("HTTP、fetch、代理认证与中途变化，代理收到域名，直连只连核验过的地址，局域网直连", async (t) => {
  let pin = "",
    auth = "";
  const via = async (name: string) => {
    const server = createServer((req, res) => {
      auth = req.headers["proxy-authorization"] ?? "";
      res.end(name);
    });
    server.on("connect", (req, socket) => {
      pin = req.url ?? "";
      auth = req.headers["proxy-authorization"] ?? "";
      if (pin.endsWith(":80")) {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        server.emit("connection", socket);
        return;
      }
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
    });
    return listen(t, server);
  };
  const first = await via("first"),
    second = await via("second");
  const direct = await listen(
    t,
    createServer((req, res) => {
      assert(!req.headers["proxy-authorization"]);
      res.end("direct");
    }),
  );
  const targets: string[] = [];
  let proxy = first;
  const bridge = await relay(
    routes(
      async (url) => {
        targets.push(url);
        return `PROXY ${proxy}`;
      },
      {},
      publicDns,
    ),
    () => system,
  );
  t.after(() => bridge.close());
  const undo = setGlobalProxyFromEnv(relayEnvironment(bridge.url));
  t.after(() => undo());
  const read = async (url: string) =>
    (await fetch(url, { signal: AbortSignal.timeout(3000) })).text();
  assert.equal(await read("http://first.invalid/"), "first");
  proxy = second;
  assert.equal(
    await new Promise<string>((resolve, reject) => {
      get("http://other.invalid/", (res) => {
        res.setEncoding("utf8").once("data", resolve);
      }).once("error", reject);
    }),
    "second",
  );
  assert.equal(await read(`http://${direct}`), "direct");
  assert.deepEqual(targets, ["http://first.invalid/", "http://other.invalid/"]);
  assert.equal(auth, "");
  await assert.rejects(
    pinnedConnection(
      new URL("https://original.invalid/token"),
      "203.0.113.6",
      AbortSignal.timeout(2000),
      bridge.url,
    ),
  );
  assert.equal(pin, "original.invalid:443");
  const { socket } = await dial(
    new URL(`http://name.invalid:${direct.split(":")[1]}`),
    [undefined],
    AbortSignal.timeout(2000),
    "127.0.0.1",
  );
  assert.equal(socket.remoteAddress, "127.0.0.1");
  socket.destroy();
  assert.equal(targets.at(-1), "https://original.invalid/");
  const url = new URL("https://another.invalid/");
  await assert.rejects(
    dial(url, [new URL(`http://login:pass@${first}`)], AbortSignal.timeout(2000)),
    /auth/,
  );
  assert.equal(auth, `Basic ${Buffer.from("login:pass").toString("base64")}`);
  const unauthenticated = new URL(bridge.url);
  const status = await new Promise((resolve, reject) => {
    request(
      { hostname: "127.0.0.1", port: unauthenticated.port, agent: false, path: url.href },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    )
      .once("error", reject)
      .end();
  });
  assert.equal(status, 407);
});
test("SOCKS5 和关闭的代理，只有 PAC 明确指定才尝试下一条", async (t) => {
  let host = "";
  const proxy = await listen(
    t,
    tcp((socket) => {
      socket.once("data", () => {
        socket.write(Buffer.from([5, 0]));
        socket.once("data", (chunk) => {
          host = chunk.subarray(5, -2).toString();
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
        });
      });
    }),
  );
  const dead = tcp();
  const addr = await listen(t, dead);
  await new Promise<void>((done) => dead.close(() => done()));
  const url = new URL("https://service.invalid/");
  await assert.rejects(dial(url, pac(`PROXY ${addr}`), AbortSignal.timeout(1500)));
  const { socket } = await dial(
    url,
    pac(`PROXY ${addr}; SOCKS5 ${proxy}`),
    AbortSignal.timeout(2000),
  );
  socket.destroy();
  assert.equal(host, "service.invalid");
});
