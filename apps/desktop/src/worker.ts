import { assemble } from "./assembly.ts";
import { Runtime } from "./config.ts";
import { HostMessage, type WorkerMessage } from "./transport.ts";
import { parseEvent, respond } from "./wire.ts";

const port = process.parentPort;
const send = (message: WorkerMessage) => port.postMessage(message);
const config = Runtime.parse(JSON.parse(process.argv[2] ?? ""));
const backend = await assemble(config, (push) => send({ type: "push", push: parseEvent(push) }));
let closing = false;
const pending = new Set<Promise<void>>();
port.on("message", ({ data }: { data: unknown }) => {
  if (closing) return;
  const message = HostMessage.parse(data);
  if (message.type === "close") {
    closing = true;
    void (async () => {
      await backend.close();
      await Promise.allSettled(pending);
      send({ type: "closed" });
      process.exit(0);
    })().catch(() => process.exit(1));
    return;
  }
  const run = respond(message.call, (call) => backend.dispatch(call, message.grants)).then(
    (reply) => send({ type: "reply", id: message.id, reply }),
  );
  pending.add(run);
  void run.finally(() => pending.delete(run));
});
send({
  type: "ready",
  settings: backend.current,
  tasks: backend.tasks,
  seq: backend.seq,
});
