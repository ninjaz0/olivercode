import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRemoteInvite, REMOTE_PATH, remoteClient, remoteKey } from "@olivercode/contracts";
import { identify, linuxGateways, macGateways, windowsGateways } from "../src/network.ts";
import { household } from "./household.ts";

test("三套系统只读默认网关缓存，以网关硬件地址和网段认家，缺失和歧义不沿用", async () => {
  const a = { name: "en0", address: "192.168.1.20", netmask: "255.255.255.0" };
  const linux = linuxGateways(
    "en0 00000000 0101A8C0 0003 0 0 0 00000000 0 0 0",
    "192.168.1.1 0x1 0x2 02:01:02:03:04:05 * en0",
    "LE",
  );
  const mac = await macGateways(async (cmd, args) => {
    if (cmd.endsWith("netstat")) return "default 192.168.1.1 UGScg en0\ndefault link#17 UCS utun3";
    assert.deepEqual(args, ["-n", "-i", "en0", "192.168.1.1"]);
    return "? (192.168.1.1) at 2:1:2:3:4:5 on en0 ifscope [ethernet]";
  });
  const win = await windowsGateways(async (_cmd, args) => {
    assert.ok(args.includes("-NonInteractive"));
    return JSON.stringify({
      address: a.address,
      ip: "192.168.1.1",
      mac: "02-01-02-03-04-05",
      profile: "Public",
    });
  });
  const id = identify([a], linux)[0]?.networkId;
  assert.ok(id);
  assert.equal(identify([a], mac)[0]?.networkId, id);
  assert.equal(identify([a], win)[0]?.networkId, id);
  assert.equal(identify([a], win)[0]?.public, true);
  assert.equal(identify([{ ...a, address: "192.168.1.21" }], linux)[0]?.networkId, id);
  assert.notEqual(identify([{ ...a, netmask: "255.255.254.0" }], linux)[0]?.networkId, id);
  assert.notEqual(
    identify(
      [a],
      linux.map((g) => ({ ...g, mac: "02:01:02:03:04:06" })),
    )[0]?.networkId,
    id,
  );
  for (const mac of ["00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "(incomplete)"])
    assert.equal(identify([a], [{ name: a.name, ip: "192.168.1.1", mac }])[0]?.networkId, "");
  const other = { name: a.name, ip: "192.168.1.2", mac: "02:01:02:03:04:06" };
  assert.equal(identify([a], [...linux, other])[0]?.networkId, "");
  assert.equal(identify([a], [{ ...other, name: "en1" }, ...linux])[0]?.networkId, id);
  assert.equal(identify([a], [])[0]?.networkId, "");
  assert.equal(identify([{ ...a, address: "8.8.8.8" }], linux).length, 0);
});

test("初次家庭确认、公用网络独立确认、同网记住、换网立即停听并提示", async (t) => {
  const { service, host, network, config, origin, start } = await household(t);
  const notices: string[] = [];
  service.subscribe((event) => {
    if (event.stopped) notices.push(event.stopped);
  });
  try {
    const plan = await host.plan(config);
    assert.equal(plan.confirmation, "home");
    await assert.rejects(host.enable({ planId: plan.planId }), /confirm_network/);
    assert.ok(!(await host.interfaces({}))[0]?.trusted);
    const stale = await host.plan(config);
    network.public = true;
    await assert.rejects(host.enable({ planId: stale.planId, confirmation: "home" }), /stale/);
    const warning = await host.plan(config);
    assert.equal(warning.confirmation, "public");
    await assert.rejects(
      host.enable({ planId: warning.planId, confirmation: "home" }),
      /confirm_network/,
    );
    await start();
    assert.equal((await host.interfaces({}))[0]?.trusted, true);
    await host.disable({});
    assert.equal((await host.plan(config)).confirmation, undefined);
    await start();
    network.networkId = "another";
    await t.waitFor(async () => assert.equal((await host.status({})).route, undefined));
    assert.deepEqual(notices, ["network_changed"]);
    assert.equal((await host.interfaces({}))[0]?.trusted, false);
    await assert.rejects(host.plan(config), /network_changed/);
    await assert.rejects(fetch(origin));
  } finally {
    await service.close();
  }
});

test("回环家庭入口拒绝明文，检测区分从未来过、来过未配对、正在核对和已连上", async (t) => {
  const { service, host, origin, start } = await household(t);
  try {
    const invite = parseRemoteInvite(new URL(await start()).hash);
    assert.ok(invite?.fingerprint);
    assert.equal((await host.check({})).stage, "listening");
    const page = await fetch(origin);
    await page.text();
    assert.equal((await host.check({})).stage, "visited");
    const post = async (message: unknown) =>
      (
        await fetch(origin + REMOTE_PATH, {
          method: "POST",
          headers: { origin, "Content-Type": "application/json" },
          body: JSON.stringify(message),
        })
      ).json();
    assert.deepEqual(await post({ type: "hello", protocol: 1, features: [], version: "1" }), {
      type: "invalid",
    });
    const c = remoteClient(post, await remoteKey(invite.fingerprint), invite.hostId);
    const claim = await c.request({ type: "pair", kind: "phone", code: invite.code, name: "手机" });
    assert.equal(claim.type, "pair");
    assert.equal((await host.check({})).stage, "pending");
    await host.decide({
      requestId: claim.request.requestId,
      allow: true,
      permissions: ["progress"],
    });
    assert.equal((await c.request({ type: "session" })).type, "session");
    assert.equal((await host.check({})).stage, "connected");
    assert.equal((await c.request({ type: "tasks" })).type, "tasks");
  } finally {
    await service.close();
  }
});
