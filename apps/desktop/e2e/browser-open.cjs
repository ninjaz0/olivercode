// Only used by the disposable hosted Windows browser exercise.
const { spawn, spawnSync } = require("node:child_process");
const { writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { createServer } = require("node:http");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");
const { pathToFileURL } = require("node:url");
const root = process.argv[2];
const conf = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
const { system, mode, control, probe, browser, action } = conf;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(control)) throw Error("invalid loopback");
const write = (name, body) => writeFileSync(join(root, name), JSON.stringify(body));
const run = (exe, args) => {
  const proc = spawn(exe, args, { windowsHide: true, detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  proc.stderr.on("data", (d) => (err = (err + d).slice(0, 400)));
  proc.on("exit", (code) => write("opened", { code, err }));
  proc.on("error", () => write("error", "launch-failed"));
  proc.unref();
  return proc.pid;
};
const cmd = join(system, "cmd.exe");
const ps = join(system, "WindowsPowerShell/v1.0/powershell.exe");
function open(url) {
  if (mode === "cmd") return run(cmd, ["/d", "/c", "start", url]);
  if (mode === "rundll")
    return run(join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", url]);
  if (["edge", "chrome", "firefox"].includes(mode))
    return run(
      browser,
      mode === "firefox"
        ? ["-new-tab", url]
        : ["--no-first-run", "--no-default-browser-check", url],
    );
  if (["headless", "automation", "profile"].includes(mode))
    return run(browser, [
      ...(mode === "headless"
        ? ["--headless=new"]
        : mode === "automation"
          ? ["--enable-automation"]
          : []),
      "--no-first-run",
      "--no-default-browser-check",
      ...(mode === "automation" ? [] : ["--user-data-dir=" + join(root, "browser-test")]),
      url,
    ]);
  return run(ps, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "Microsoft.PowerShell.Management\\Start-Process '" + url + "'",
  ]);
}
async function main() {
  const fake = ["chrome.exe", "msedge.exe"].map((name) => run(join(root, "项目", name), ["show"]));
  const redirect = (req, res) => {
    res.writeHead(302, { Location: control + "/one" });
    res.end();
  };
  let port;
  if (mode === "vite") {
    const { createServer: dev } = await import(pathToFileURL(conf.vite).href);
    const server = await dev({
      configFile: false,
      root,
      logLevel: "silent",
      appType: "custom",
      server: { host: "127.0.0.1", port: 0, open: true, hmr: false },
      plugins: [
        {
          name: "oc-loopback",
          configureServer(s) {
            s.middlewares.use(redirect);
          },
        },
      ],
    });
    await server.listen();
    port = server.httpServer.address().port;
  } else {
    const server = createServer(redirect);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = server.address().port;
    open("http://localhost:" + port + "/");
  }
  write("ready", { port, pid: process.pid, fake });
  for (let i = 0; i < (action === "login-timeout" ? 5500 : 550); i++) {
    if (action !== "root" && existsSync(join(root, "exit"))) process.exit(0);
    if (existsSync(join(root, "probe"))) {
      const r = spawnSync(probe, [], { encoding: "utf8", windowsHide: true, detached: true });
      write("members", r.stdout);
      require("node:fs").unlinkSync(join(root, "probe"));
    }
    if (existsSync(join(root, "another"))) {
      if (mode === "vite") run(cmd, ["/d", "/c", "start", control + "/two"]);
      else open(control + "/two");
      require("node:fs").unlinkSync(join(root, "another"));
    }
    await delay(120);
  }
  write("error", "safety-timeout");
  process.exit(2);
}
main().catch((e) => {
  write("error", "internal " + e.code + " " + e.name);
  process.exit(1);
});
