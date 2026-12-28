import assert from "node:assert/strict";
import { connect, createServer } from "node:net";

const args = process.argv.slice(2);
assert.equal(args.at(-1), "test-host");
assert.ok(
  args.includes("StrictHostKeyChecking=yes") &&
    args.includes("BatchMode=yes") &&
    args.includes("ExitOnForwardFailure=yes"),
);
const [address, port, target, remote] = (args[args.indexOf("-L") + 1] ?? "").split(":");
assert.equal(address, "127.0.0.1");
assert.equal(target, address);
createServer((client) => {
  const service = connect(Number(remote), target);
  service.on("error", () => client.destroy());
  client.on("error", () => service.destroy());
  client.pipe(service).pipe(client);
}).listen(Number(port), address);
