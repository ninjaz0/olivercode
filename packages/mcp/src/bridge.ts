// The child understands no engine commands and never writes a log or a file.
import { connect } from "node:net";

const { OC_PIPE, OC_TICKET } = process.env;
delete process.env.OC_PIPE;
delete process.env.OC_TICKET;
if (!OC_PIPE || !OC_TICKET) process.exit(1);
const socket = connect(OC_PIPE);
function exit() {
  socket.destroy();
  process.exit(0);
}
socket.on("error", exit).on("close", exit);
process.stdout.on("error", exit);
process.stdin.on("error", exit).on("end", exit);
socket.once("connect", () => {
  socket.write(`${OC_TICKET}\n`);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});
