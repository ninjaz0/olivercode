import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ConditionCommand } from "@olivercode/contracts";
import { shellEnvironment } from "../../launcher/environment.ts";
import type { Options } from "./dispatch.ts";

export async function folderId(dir: string) {
  if (!isAbsolute(dir) || (await realpath(dir)) !== dir) throw new Error("folder_changed");
  const info = await lstat(dir, { bigint: true });
  if (!info.isDirectory() || !info.ino) throw new Error("folder_changed");
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}

const windows = process.platform === "win32";
const system = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
function stop(pid: number) {
  if (windows) {
    spawn(system("taskkill.exe"), ["/pid", String(pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    }).on("error", () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already exited */
    }
  }
}

// The command is exactly the single line shown in the native prompt. The folder
// is passed as cwd, never interpolated. Neither stream is kept in history.
export function conditions(
  limits = { milliseconds: 60_000, bytes: 64 * 1024 },
): NonNullable<Options["condition"]> {
  return {
    folderId,
    async run(dir, command, signal) {
      if (signal.aborted) return "interrupted";
      ConditionCommand.parse(command);
      const child = spawn(
        windows ? system("cmd.exe") : "/bin/sh",
        windows ? ["/d", "/s", "/c", `"${command}"`] : ["-c", command],
        {
          cwd: dir,
          detached: !windows,
          windowsHide: true,
          windowsVerbatimArguments: windows,
          stdio: ["ignore", "pipe", "pipe"],
          env: shellEnvironment(),
        },
      );
      return new Promise((resolve) => {
        let size = 0;
        let ended = false;
        function end(
          result: "passed" | "unmet" | "timeout" | "overflow" | "interrupted" | "failed",
          kill = false,
        ) {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          if (kill && child.pid) stop(child.pid);
          child.stdout.destroy();
          child.stderr.destroy();
          resolve(result);
        }
        const abort = () => end("interrupted", true);
        const timer = setTimeout(() => end("timeout", true), limits.milliseconds);
        signal.addEventListener("abort", abort, { once: true });
        const count = (chunk: Buffer) => {
          size += chunk.length;
          if (size > limits.bytes) end("overflow", true);
        };
        child.stdout.on("data", count);
        child.stderr.on("data", count);
        child.once("error", () => end("failed"));
        child.once("close", (code) =>
          end(code === 0 ? "passed" : code === null ? "failed" : "unmet"),
        );
      });
    },
  };
}
