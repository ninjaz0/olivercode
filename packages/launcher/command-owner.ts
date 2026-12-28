import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

// Windows' job launcher already monitors the engine and the desktop. POSIX
// has no equivalent death signal shared by macOS and Linux. Keep a read end
// for the engine's lifetime and duplicate the adapter's stdin writer (fd 3):
// on an engine crash this keeps the adapter from exiting on EOF and orphaning
// a shell which has put itself in another process group. No PID file survives.
const cleanup = `
if IFS= read -r done; then exit 0; fi
root=$1
/bin/kill -STOP "$root" 2>/dev/null || exit 0
# Only the adapter's descendants, including new process groups. Read no
# command lines, shell profiles or environment variables.
children=$(/bin/ps -ax -o pid=,ppid= | /usr/bin/awk -v root="$root" '
  { parent[$1]=$2 }
  END {
    for (p in parent) {
      q=p
      for (i=0; q>1 && i<64; i++) {
        if (q==root) { if (p!=root) print p; break }
        q=parent[q]
      }
    }
  }')
if [ -n "$children" ]; then /bin/kill -KILL $children 2>/dev/null; fi
/bin/kill -KILL "$root" 2>/dev/null
`;

export function guardCommands(child: ChildProcessWithoutNullStreams) {
  if (process.platform === "win32" || !child.pid || child.pid < 2 || child.stdin.destroyed) return;
  const owner = spawn("/bin/sh", ["-c", cleanup, "oc-command-owner", String(child.pid)], {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    stdio: ["pipe", "ignore", "ignore", child.stdin],
    detached: true,
  });
  owner.stdin?.on("error", () => {});
  const finished = new Promise<void>((resolve) => {
    owner.once("error", () => resolve());
    owner.once("close", () => resolve());
  });
  const disarm = () => {
    if (owner.stdin?.writable) owner.stdin.end("closed\n");
    return finished;
  };
  // A dead adapter's PID is never a capability to stop a later process.
  child.once("exit", disarm);
  return disarm;
}
