import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { REMOTE_PATH, type RemoteTransport, remoteClient, remoteKey } from "@olivercode/contracts";
import { maxBytes } from "../src/devices.ts";
import { createRemote } from "../src/index.ts";
import { cli, type Machine, prepare } from "../src/routes.ts";
import { fixture } from "./fixture.ts";

async function port() {
  const server = createServer();
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
async function setup(t: TestContext, machine?: Machine) {
  const f = fixture(t);
  const webDir = join(f.dir, "web");
  mkdirSync(webDir);
  writeFileSync(join(webDir, "index.html"), "<main>手机</main>");
  writeFileSync(join(webDir, "private.txt"), "hidden");
  const server = createRemote({
    ...f.backend,
    machine: machine ?? {
      interfaces: async () => [],
      start: () => assert.fail(),
      read: () => assert.fail(),
    },
    dataDir: f.dir,
    webDir,
    intervalMs: 20,
  });
  const h = server.handlers;
  f.defer(() => server.close());
  const socket = await port();
  await socket.close();
  const config = { mode: "local", port: socket.port } as const;
  return { h, config, server, f };
}

test("默认关，计划限用一次，回环服务只读同源静态资产，拦截跨站和超大请求", async (t) => {
  const { h, config } = await setup(t);
  assert.equal((await h.status({})).route, undefined);
  await assert.rejects(h.invite({}), /not_running/);
  const { planId, origin } = await h.plan(config);
  await h.enable({ planId });
  await assert.rejects(h.enable({ planId }), /stale/);
  const page = await fetch(origin);
  assert.equal(await page.text(), "<main>手机</main>");
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal((await fetch(`${origin}/private.txt`)).status, 404);
  assert.equal((await fetch(`${origin}/index.html?code=123`)).status, 404);
  assert.equal((await h.check({})).stage, "local");
  const post = (body: string, extra: Record<string, string> = {}) =>
    fetch(origin + REMOTE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...extra },
      body,
    });
  assert.equal((await post("{}", { origin: "https://unrelated.invalid" })).status, 403);
  assert.equal((await post("{}", { origin: "" })).status, 403);
  assert.equal((await post("{}", { "content-type": "text/plain" })).status, 403);
  assert.equal((await post("x".repeat(maxBytes + 1))).status, 413);
  assert.equal((await post("{")).status, 400);
  const raw = await import("node:http");
  const status = await new Promise<number | undefined>((resolve, reject) =>
    raw
      .get(origin, { headers: { host: "example.invalid" } }, (r) => {
        r.resume();
        resolve(r.statusCode);
      })
      .on("error", reject),
  );
  assert.equal(status, 403);
  await h.disable({});
  await assert.rejects(fetch(origin));
});
test("扫码核对 → 任务和卡片 → 丢包查回执 → 撤销时打断长轮询", async (t) => {
  const { h, config, f } = await setup(t);
  const { planId, origin } = await h.plan(config);
  await h.enable({ planId });
  const { url } = await h.invite({});
  const [hostId, code] = new URL(url).hash.slice(6).split(".");
  assert.ok(hostId && code);
  const send: RemoteTransport = async (message) => {
    const res = await fetch(origin + REMOTE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(message),
    });
    return res.json();
  };
  const keys = await remoteKey();
  const c = remoteClient(send, keys, hostId);
  const pair = await c.request({ type: "pair", name: "手机", kind: "phone", code });
  assert.equal(pair.type, "pair");
  const status = await h.status({});
  assert.equal(pair.request.digits, status.pending?.digits);
  assert.ok(!JSON.stringify(status).includes(code));
  await h.decide({
    requestId: pair.request.requestId,
    allow: true,
    permissions: ["progress", "details", "respond"],
  });
  const list = await c.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(list.tasks[0]?.taskId, "demo");
  const commandId = crypto.randomUUID();
  const lost = remoteClient(
    async (message) => {
      const reply = await send(message);
      if (message.type === "call") throw new Error("lost");
      return reply;
    },
    keys,
    hostId,
  );
  await assert.rejects(
    lost.request({
      type: "approve",
      commandId,
      requestId: "read",
      taskId: "demo",
      turnId: "turn",
      optionId: "yes",
    }),
    /lost/,
  );
  const receipt = await c.request({ type: "receipt", commandId });
  assert.equal(receipt.type, "receipt");
  assert.equal(receipt.status, "done");
  assert.equal(f.receipts.size, 1);
  const pending = assert.rejects(c.request({ type: "tasks", cursor: list.cursor, waitMs: 25000 }));
  for (let i = 0; i < 100 && !f.listeners.size; i++) await delay(5);
  assert.equal(f.listeners.size, 1);
  const device = (await h.status({})).devices[0];
  assert.ok(device);
  await h.revoke({ deviceId: device.deviceId });
  await pending;
  assert.deepEqual(await c.request({ type: "tasks" }), { type: "error", code: "unpaired" });
  assert.equal(f.listeners.size, 0);
});
test("端口已占提示，网络未知禁止，Serve 配置预览后变更会拒绝", async (t) => {
  let configData: unknown = {};
  const machine: Machine = {
    interfaces: async () => [
      { address: "192.168.1.10", private: false, networkId: "", name: "test" },
    ],
    read: async (args) =>
      args[0] === "status"
        ? { BackendState: "Running", Self: { DNSName: "test.sample.ts.net." } }
        : configData,
    start: () => assert.fail(),
  };
  const { h, config } = await setup(t, machine);
  const occupied = await port();
  try {
    const { planId } = await h.plan({ ...config, port: occupied.port });
    await assert.rejects(h.enable({ planId }), /port_busy/);
  } finally {
    await occupied.close();
  }
  await assert.rejects(
    prepare(
      { mode: "lan", port: config.port, address: "192.168.1.10", domain: "test.example" },
      machine,
      "",
    ),
    /network_changed/,
  );
  const tail = { ...config, mode: "tailscale" } as const;
  const p = await h.plan(tail);
  assert.ok(p.commands[0]?.includes("serve --https=443 http://127.0.0.1:"));
  configData = { TCP: { "8080": { HTTP: true } } };
  await assert.rejects(h.enable({ planId: p.planId }), /stale/);
  configData = { TCP: { "443": { HTTPS: true } } };
  assert.equal((await h.plan(tail)).blocked, "serve_busy");
  configData = { AllowFunnel: { "test.sample.ts.net:443": true } };
  assert.equal((await h.plan(tail)).blocked, "funnel_active");
});
test("用假组网程序验证只撤自己的前台会话、退出私网时停听", async (t) => {
  const children: Awaited<ReturnType<Machine["start"]>>[] = [];
  let running = true;
  let target: string | undefined;
  const machine: Machine = {
    interfaces: async () => [],
    async read(args) {
      if (args[0] === "status")
        return {
          BackendState: running ? "Running" : "Stopped",
          Self: { DNSName: "test.sample.ts.net." },
        };
      assert.deepEqual(args, ["serve", "status", "--json"]);
      return {
        TCP: { "8080": { HTTP: true } },
        Foreground: target
          ? {
              session: {
                TCP: { "443": { HTTPS: true } },
                Web: { "test.sample.ts.net:443": { Handlers: { "/": { Proxy: target } } } },
              },
            }
          : {},
      };
    },
    async start(args) {
      target = args[2];
      const child = await cli(() => process.execPath).start(["-e", "setInterval(()=>{}, 1000)"]);
      children.push(child);
      return child;
    },
  };
  const { h, config, server, f } = await setup(t, machine);
  const notices: string[] = [];
  server.subscribe(({ stopped }) => {
    if (stopped) notices.push(stopped);
  });
  f.defer(async () => {
    for (const child of children) await child.close();
  });
  const p = await h.plan({ ...config, mode: "tailscale" });
  assert.deepEqual(p.existing, ["HTTP 8080"]);
  await h.enable({ planId: p.planId });
  assert.equal((await h.status({})).origin, "https://test.sample.ts.net");
  assert.equal(children[0]?.alive(), true);
  running = false;
  for (let i = 0; i < 100 && children[0]?.alive(); i++) await delay(10);
  assert.equal(children[0]?.alive(), false);
  assert.equal((await h.status({})).problem, "tailscale_offline");
  assert.equal((await h.status({})).route, undefined);
  assert.deepEqual(notices, ["tailscale_offline"]);
});

test("家庭路线只选指定专用网卡，切到公用、同地址换网或网卡消失都失效", async (t) => {
  const f = fixture(t);
  const address = "192.168.1.10";
  const selected = { address, private: true, networkId: "my-home", name: "home" };
  let items = [selected];
  const machine: Machine = {
    interfaces: async () => items,
    read: () => assert.fail(),
    start: () => assert.fail(),
  };
  const home = { mode: "lan", port: 47831, address, domain: "test.example" } as const;
  await assert.rejects(prepare(home, machine, f.dir), /certificate_missing/);
  for (const file of ["fullchain.pem", "privkey.pem"]) writeFileSync(join(f.dir, file), "fixture");
  // Test the selector only. Never pass this address or the dummy PEM files to listen().
  const plan = await prepare(home, machine, f.dir);
  assert.equal(plan.address, address);
  assert.equal(plan.origin, "https://test.example:47831");
  assert.equal(await plan.valid?.(), true);
  items = [{ ...selected, private: false }];
  assert.equal(await plan.valid?.(), false);
  items = [{ ...selected, networkId: "another" }];
  assert.equal(await plan.valid?.(), false);
  items = [];
  assert.equal(await plan.valid?.(), false);
});

test("组网程序卡在等待映射时退出，立刻结束自己的前台子进程", async (t) => {
  let child: Awaited<ReturnType<Machine["start"]>> | undefined;
  const machine: Machine = {
    interfaces: async () => [],
    read: async (args) =>
      args[0] === "status"
        ? { BackendState: "Running", Self: { DNSName: "test.sample.ts.net." } }
        : {},
    async start() {
      child = await cli(() => process.execPath).start(["-e", "setInterval(()=>{}, 1000)"]);
      return child;
    },
  };
  const { h, config, server, f } = await setup(t, machine);
  f.defer(async () => {
    await child?.close();
  });
  const p = await h.plan({ ...config, mode: "tailscale" });
  const refused = assert.rejects(h.enable({ planId: p.planId }), /serve_failed/);
  await t.waitFor(() => assert.ok(child?.alive()));
  await server.close();
  await refused;
  assert.equal(child?.alive(), false);
});

test("回环入口按来源计数，超过十秒窗口内的限额要求稍后再试", async (t) => {
  const { h, config } = await setup(t);
  const { planId, origin } = await h.plan(config);
  await h.enable({ planId });
  for (let i = 0; i < 300; i++) {
    const res = await fetch(`${origin}/unused`);
    assert.equal(res.status, 404);
    await res.text();
  }
  const limited = await fetch(origin);
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { type: "error", code: "slow_down" });
  assert.equal((await h.check({})).ok, true);
});
