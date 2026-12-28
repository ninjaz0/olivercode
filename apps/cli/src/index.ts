import { spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { ServiceError } from "@olivercode/contracts";
import { devPath } from "../../desktop/src/config.ts";
import { flag } from "../../host/src/service.ts";
import { runCli } from "./cli.ts";
import { runMcp } from "./mcp.ts";

const args = process.argv.slice(2);
const packaged = args[0] === "--olivercode-installed";
if (packaged) args.shift();
function data() {
  if (!packaged) {
    const dir = import.meta.filename.endsWith(".ts")
      ? resolve(import.meta.dirname, "../../desktop/dist")
      : import.meta.dirname;
    return devPath(dir);
  }
  const home = homedir();
  return join(
    process.platform === "darwin"
      ? join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? (process.env.APPDATA ?? join(home, "AppData", "Roaming"))
        : (process.env.XDG_CONFIG_HOME ?? join(home, ".config")),
    "OliverCode",
  );
}
process.exitCode =
  args.length === 1 && args[0] === "mcp"
    ? await runMcp(data())
    : await runCli(args, {
        root: data(),
        packaged,
        input: async () => {
          if (process.stdin.isTTY) throw new ServiceError("invalid_arguments");
          process.stdin.setEncoding("utf8");
          let text = "";
          for await (const chunk of process.stdin) text += chunk;
          return text;
        },
        out: (value) => process.stdout.write(`${value}\n`),
        err: (value) => process.stderr.write(`${value}\n`),
        confirm:
          process.stdin.isTTY && process.stderr.isTTY
            ? async (message) => {
                const editor = createInterface({ input: process.stdin, output: process.stderr });
                try {
                  return (await editor.question(`${message} [y/N] `)).trim().toLowerCase() === "y";
                } finally {
                  editor.close();
                }
              }
            : undefined,
        start: packaged
          ? async (background) => {
              const env = { ...process.env };
              delete env.ELECTRON_RUN_AS_NODE;
              const child = spawn(process.execPath, background ? [flag] : [], {
                env,
                detached: !background,
                windowsHide: true,
                stdio: "ignore",
              });
              await once(child, "spawn");
              if (!background) {
                child.unref();
                return;
              }
              const stop = () => child.kill("SIGTERM");
              process.once("SIGINT", stop);
              process.once("SIGTERM", stop);
              try {
                const [code] = await once(child, "exit");
                if (code !== 0) throw new ServiceError("engine_unavailable");
              } finally {
                process.off("SIGINT", stop);
                process.off("SIGTERM", stop);
              }
            }
          : undefined,
      });
