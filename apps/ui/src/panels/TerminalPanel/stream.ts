import type { AppClient, TerminalInfo } from "@olivercode/contracts";

type Source = Pick<AppClient["terminal"], "subscribe" | "replay">;
type Output = Extract<Parameters<Parameters<Source["subscribe"]>[0]>[0], { type: "output" }>;

// Subscribe first, then let one writer own the screen. While xterm is busy,
// backfill from the service instead of accumulating an unbounded renderer queue.
export function follow(
  terminal: Source,
  {
    terminalId,
    instance,
    loginAgentId,
  }: Pick<TerminalInfo, "terminalId" | "instance" | "loginAgentId">,
  write: (data: string, reset: boolean) => Promise<void>,
  failed: (reason: "lost" | "replaced") => void,
) {
  let seq = -1;
  let disposed = false;
  let writing = false;
  let refresh = true;
  let held: Output[] = [];
  let bytes = 0;
  function stop() {
    if (disposed) return;
    disposed = true;
    off();
    held = [];
  }
  function fail(reason: "lost" | "replaced") {
    if (disposed) return;
    stop();
    failed(reason);
  }
  async function drain() {
    if (disposed || writing) return;
    writing = true;
    try {
      let gapAt = -1;
      while (!disposed && (refresh || held.length)) {
        if (refresh) {
          refresh = false;
          if (loginAgentId && seq >= 0) return fail("lost");
          const reply = await terminal.replay({
            terminalId,
            instance,
            after: seq >= 0 ? seq : undefined,
          });
          if (disposed) return;
          if (reply.kind === "replaced" || reply.instance !== instance) return fail("replaced");
          if (reply.seq < seq || (gapAt === seq && reply.seq === seq && seq >= 0))
            return fail("lost");
          seq = reply.seq;
          if (reply.data || reply.kind !== "delta") await write(reply.data, reply.kind !== "delta");
          continue;
        }
        const batch = held;
        held = [];
        bytes = 0;
        let data = "";
        for (const event of batch) {
          if (event.seq <= seq) continue;
          if (event.seq !== seq + 1) {
            gapAt = seq;
            refresh = true;
            break;
          }
          seq = event.seq;
          data += event.data;
        }
        if (data) await write(data, false);
      }
    } catch {
      fail("lost");
    } finally {
      writing = false;
    }
  }
  const off = terminal.subscribe((event) => {
    if (event.type !== "output" || event.terminalId !== terminalId || disposed || event.seq <= seq)
      return;
    if (event.instance !== instance) return;
    bytes += event.data.length;
    if (bytes > 256 * 1024 || held.length >= 512) {
      held = [];
      bytes = 0;
      refresh = true;
    } else held.push(event);
    void drain();
  });
  // Sign-in prefix is read once. Do not consume it from a discarded StrictMode mount.
  if (loginAgentId) queueMicrotask(() => void drain());
  else void drain();
  return {
    stop,
    sync() {
      if (loginAgentId || disposed) return;
      refresh = true;
      void drain();
    },
  };
}
