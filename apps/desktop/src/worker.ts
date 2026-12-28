import { setGlobalProxyFromEnv } from "node:http";
import { z } from "zod";
import { configureNetwork, relayEnvironment } from "../../../packages/launcher/proxy.ts";
import { assemble } from "./assembly.ts";
import { webClient } from "./browser/transport.ts";
import { Runtime } from "./config.ts";
import { HostMessage, type WorkerMessage } from "./transport.ts";
import { vaultClient } from "./vault.ts";
import { parseEvent, respond } from "./wire.ts";

const port = process.parentPort;
const send = (message: WorkerMessage) => port.postMessage(message);
const incoming = z.union([
  HostMessage,
  z.strictObject({ type: z.literal("initialize"), config: Runtime }),
]);
let network: Runtime["network"];
let opening: ReturnType<typeof assemble> | undefined;
const stop = new AbortController();
const { signal } = stop;
const web = webClient(send, signal);
const vault = vaultClient(send, signal);
const pending = new Set<Promise<void>>();

// Keep one listener from the very first message. close may arrive instead of
// initialize, during assembly, or while the first program probes are running.
async function receive(data: unknown) {
  if (signal.aborted) return;
  const message = incoming.parse(data);
  if (message.type === "network") {
    if (network) Object.assign(network, { direct: message.direct, idle: message.idle });
    return;
  }
  if (message.type === "pictureResult") return web.picture(message);
  if (message.type === "webResult") return web.receive(message);
  if (message.type === "vaultResult") return vault.receive(message);
  if (message.type === "close") {
    stop.abort();
    const backend = await opening;
    await backend?.close();
    await Promise.allSettled(pending);
    send({ type: "closed" });
    process.exit(0);
  }
  if (message.type === "initialize") {
    if (opening) throw new Error("already_initialized");
    network = message.config.network;
    if (network) {
      configureNetwork(network);
      setGlobalProxyFromEnv(relayEnvironment(network.relay));
    }
    opening = assemble(
      message.config,
      (push) => send({ type: "push", push: parseEvent(push) }),
      signal,
      vault.call,
      web.bridge,
    );
    const backend = await opening;
    if (!backend || signal.aborted) return;
    try {
      await backend.start();
    } catch (error) {
      if (signal.aborted) return; // setup.close() cancelled a probe.
      await backend.close();
      throw error;
    }
    if (!signal.aborted)
      send({ type: "ready", settings: backend.current, tasks: backend.tasks, seq: backend.seq });
    return;
  }
  const backend = await opening;
  if (!backend) throw new Error("not_initialized");
  if (message.type === "power") {
    backend.power(message.power);
    return;
  }
  const grants = message.type === "secret" ? {} : message.grants;
  const run = respond(message.call, (call) => backend.dispatch(call, grants)).then((reply) =>
    send({ type: "reply", id: message.id, reply }),
  );
  pending.add(run);
  void run.finally(() => pending.delete(run));
}

port.on("message", ({ data }: { data: unknown }) => {
  void receive(data).catch(() => process.exit(1));
});
