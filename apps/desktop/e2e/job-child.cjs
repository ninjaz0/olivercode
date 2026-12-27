// Synthetic processes for the packaged Windows tests. Every live role has a
// heartbeat and a short upper bound, even if an assertion or its owner fails.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function start(root, name, role) {
  const file = (suffix) => path.join(root, `${name}-${suffix}`);
  const mark = (suffix, value) => fs.writeFileSync(file(suffix), String(value));
  mark(`${role}.pid`, process.pid);
  const launch = (kind) =>
    spawn(process.execPath, [__filename, root, name, kind], {
      detached: kind === "detached" || kind === "leaf",
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  if (role === "branch") {
    launch("leaf");
    return;
  }
  if (role === "root") {
    mark("parent.pid", process.ppid);
    for (const kind of ["normal", "detached", "branch"]) launch(kind);
    if (name === "T" || name === "U") {
      const server = require("node:net").createServer((socket) => socket.end());
      server.listen(0, "127.0.0.1", () => mark("port", server.address().port));
    }
  }
  const deadline = Date.now() + 25000;
  const pulse = () => {
    if (!fs.existsSync(root) || fs.existsSync(path.join(root, "end"))) process.exit(0);
    if (Date.now() > deadline) {
      mark("timeout", role);
      process.exit(1);
    }
    if (role === "root" && fs.existsSync(file("exit"))) process.exit(29);
    mark(`${role}.live`, Date.now());
  };
  pulse();
  setInterval(pulse, 100);
}
module.exports = start;
if (require.main === module) start(...process.argv.slice(2));
