import type { AppClient, Task, TerminalInfo } from "@olivercode/contracts";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";

type Event = Parameters<Parameters<AppClient["terminal"]["subscribe"]>[0]>[0];
type Update = Exclude<Event, { type: "output" }>;
interface Sessions {
  sessions: TerminalInfo[] | undefined;
  error: boolean;
  reload: () => void;
}
// The header, terminal and preview on one task use the same list and subscription.
export const TerminalSessions = createContext<Sessions | null>(null);
export function useTerminals({ workDir: projectDir, taskId }: Task): Sessions {
  const shared = useContext(TerminalSessions);
  const subscribe = shared === null;
  const { terminal } = useClient();
  const [sessions, setSessions] = useState<TerminalInfo[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry((n) => n + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: user-requested retries resubscribe
  useEffect(() => {
    if (!subscribe) return;
    let disposed = false;
    let pending: Update[] | undefined = [];
    const belongs = (info: TerminalInfo) =>
      !info.loginAgentId &&
      (!info.taskId || info.taskId === taskId) &&
      info.projectDir === projectDir;
    const apply = (old: TerminalInfo[], event: Update) => {
      if (event.type === "closed") return old.filter((x) => x.terminalId !== event.terminalId);
      if (!belongs(event.terminal)) return old;
      const i = old.findIndex((x) => x.terminalId === event.terminal.terminalId);
      return i === -1 ? [...old, event.terminal] : old.with(i, event.terminal);
    };
    const off = terminal.subscribe((event) => {
      if (event.type === "output") return;
      if (pending) pending.push(event);
      else setSessions((old) => old && apply(old, event));
    });
    setError(false);
    setSessions(undefined);
    void terminal.list({ projectDir }).then(
      ({ terminals }) => {
        if (disposed) return;
        const base = terminals.filter((x) => !x.loginAgentId && (!x.taskId || x.taskId === taskId));
        setSessions(pending?.reduce(apply, base) ?? base);
        pending = undefined;
      },
      () => {
        if (!disposed) {
          setError(true);
          pending = undefined;
        }
      },
    );
    return () => {
      disposed = true;
      off();
    };
  }, [terminal, taskId, projectDir, retry, subscribe]);
  return shared ?? { sessions, error, reload };
}

// Subscribe before requesting replay. Drop duplicate events included in the reply and
// fetch a fresh snapshot on a sequence gap instead of appending to a corrupted screen.
export function follow(
  terminal: AppClient["terminal"],
  terminalId: string,
  write: (data: string, reset: boolean) => void,
  failed: () => void,
) {
  let seq = 0;
  let disposed = false;
  let buffer: Extract<Event, { type: "output" }>[] | undefined = [];
  let gap = false;
  function apply(event: Extract<Event, { type: "output" }>) {
    if (buffer) {
      buffer.push(event);
      return;
    }
    if (event.seq <= seq) return;
    if (event.seq > seq + 1) {
      if (gap) {
        disposed = true;
        off();
        failed();
        return;
      }
      gap = true;
      buffer = [event];
      void replay();
    } else {
      gap = false;
      seq = event.seq;
      write(event.data, false);
    }
  }
  async function replay() {
    try {
      const data = await terminal.replay({ terminalId });
      if (disposed) return;
      seq = data.seq;
      write(data.data, true);
      const held = buffer ?? [];
      buffer = undefined;
      for (const e of held) if (!disposed) apply(e);
      if (!buffer) gap = false;
    } catch {
      if (!disposed) {
        off();
        failed();
      }
    }
  }
  const off = terminal.subscribe((e) => {
    if (e.type === "output" && e.terminalId === terminalId) apply(e);
  });
  void replay();
  return () => {
    disposed = true;
    off();
  };
}
