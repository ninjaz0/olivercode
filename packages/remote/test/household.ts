import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createRemote } from "../src/index.ts";
import { listen } from "../src/listener.ts";
import type { Interface } from "../src/network.ts";
import { fixture } from "./fixture.ts";

// Only the selector sees the fictional network. Remap both the socket and the
// expected Host/Origin to loopback before creating the server.
export async function household(t: TestContext, webDir?: string) {
  const f = fixture(t);
  const probe = createServer();
  await new Promise<void>((resolve, reject) =>
    probe.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const port = address.port;
  const origin = `http://127.0.0.1:${port}`;
  const network: Interface = {
    name: "Wi-Fi",
    address: "192.168.51.31",
    networkId: "example-home",
    private: false,
  };
  const config = {
    mode: "lan",
    address: network.address,
    port,
    networkId: network.networkId,
  } as const;
  const service = createRemote(
    {
      ...f.backend,
      webDir: webDir ?? join(import.meta.dirname, "../web"),
      dataDir: f.dir,
      intervalMs: 25,
      machine: {
        interfaces: async () => [{ ...network }],
        read: () => assert.fail(),
        start: () => assert.fail(),
      },
    },
    (route, port, ...args) => {
      assert.equal(route.address, network.address);
      assert.ok(!route.tls);
      // The home channel key. A plain page on this route would have none.
      assert.ok(args[3]);
      return listen({ ...route, origin, address: "127.0.0.1" }, port, ...args);
    },
  );
  f.defer(() => service.close());
  const host = service.handlers;
  async function start() {
    const plan = await host.plan(config);
    await host.enable({ planId: plan.planId, confirmation: plan.confirmation });
    const invite = await host.invite({});
    return `${origin}/${new URL(invite.url).hash}`;
  }
  return { service, host, network, config, origin, start, f };
}
