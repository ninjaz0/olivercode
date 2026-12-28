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
      if (event.type === "closed")
        return old.filter(
          (x) =>
            x.terminalId !== event.terminalId ||
            (!!event.instance && event.instance !== x.instance),
        );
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
        const base = terminals.filter(belongs);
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
