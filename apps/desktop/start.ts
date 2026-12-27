import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { aiEnvironment, childEnvironment, devDirectory } from "./src/config.ts";

// IDE terminals may set ELECTRON_RUN_AS_NODE. Only the fake ACP process needs it.
const electron: string = createRequire(import.meta.url)("electron");
const data = devDirectory(join(import.meta.dirname, "dist"));
const env = childEnvironment(data);
if (process.env.OLIVERCODE_REAL_AI === "1")
  Object.assign(env, aiEnvironment(homedir()), { OLIVERCODE_REAL_AI: "1" });
for (const key of [
  "OLIVERCODE_DEV_PROFILE",
  "OLIVERCODE_GIT",
  "OLIVERCODE_ADAPTER_NODE",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
const child = spawn(
  electron,
  [
    join(import.meta.dirname, "dist"),
    `--user-data-dir=${data}`,
    "--use-mock-keychain",
    "--password-store=basic",
  ],
  {
    stdio: "inherit",
    env,
  },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (child.exitCode === null && !child.signalCode && process.platform !== "win32")
      child.kill(signal);
  });
}
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
