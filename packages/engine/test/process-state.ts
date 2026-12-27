import { readFileSync } from "node:fs";

// kill(pid, 0) succeeds for zombies as well as live processes. Only a Linux
// stat state of Z proves exit before PID 1 has reaped the adopted process.
export function processState(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  readStat: (pid: number) => string = (id) => readFileSync(`/proc/${id}/stat`, "utf8"),
) {
  const exists = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  };
  if (!exists()) return "gone";
  if (platform === "linux") {
    try {
      const line = readStat(pid);
      // comm may contain whitespace and closing parentheses.
      const end = line.lastIndexOf(")");
      if (
        end > 0 &&
        line
          .slice(end + 1)
          .trimStart()
          .split(/\s+/, 1)[0] === "Z"
      )
        return "zombie";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !exists()) return "gone";
      throw error;
    }
  }
  return "running";
}
