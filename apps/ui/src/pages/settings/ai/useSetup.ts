import type { AgentStatus, InstallProgress, SetupAgent } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useApp } from "../../../app/store.ts";
import { copy, problem } from "./text.ts";

export function usable(agent: SetupAgent, status?: AgentStatus, loginCompleted = false) {
  return (
    agent.enabled &&
    agent.state === "ready" &&
    status &&
    status.installed !== false &&
    (status.login === "authenticated" ||
      status.login === "not_required" ||
      (status.login === "unknown" &&
        !status.capabilities.authStatus &&
        (!status.loginMethods.length || loginCompleted)))
  );
}

export function useSetup() {
  const { setup, engine } = useClient();
  const engineAgents = useApp((s) => s.agents);
  const [completed, setCompleted] = useState(new Set<string>());
  const [agents, setAgents] = useState<SetupAgent[]>();
  const [installs, setInstalls] = useState(new Map<string, InstallProgress>());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [errors, setErrors] = useState(new Map<string, string>());
  const [busy, setBusy] = useState(new Map<string, string>());
  const pending = useRef(new Set<string>());
  const error = useCallback((id: string, text: string) => {
    setErrors((before) => new Map(before).set(id, text));
  }, []);
  const act = useCallback(
    async (id: string, label: string, fallback: string, work: () => Promise<void>) => {
      if (pending.current.has(id)) return;
      pending.current.add(id);
      setBusy((before) => new Map(before).set(id, label));
      error(id, "");
      try {
        await work();
        return true;
      } catch (e) {
        error(id, problem(e, fallback));
        return false;
      } finally {
        pending.current.delete(id);
        setBusy((before) => {
          const next = new Map(before);
          next.delete(id);
          return next;
        });
      }
    },
    [error],
  );
  const request = useCallback(
    async (
      agentId: string,
      action:
        | { type: "inspect" | "logout" | "refresh_quota" }
        | { type: "login"; methodId: string },
    ) => {
      const result = await engine.request({ ...action, agentId, commandId: crypto.randomUUID() });
      if (result.type !== "receipt" || result.status !== "done") throw new Error();
      if (action.type === "login" || action.type === "logout")
        setCompleted((old) => {
          const next = new Set(old);
          if (action.type === "login") next.add(agentId);
          else next.delete(agentId);
          return next;
        });
    },
    [engine],
  );
  const inspect = useCallback(
    (a: SetupAgent) => {
      if (a.state === "ready" && a.enabled)
        return act(a.agentId, copy.checking, copy.failedInspect, () =>
          request(a.agentId, { type: "inspect" }),
        );
    },
    [act, request],
  );

  const load = useCallback(
    async (refresh: boolean) => {
      setLoading(true);
      setLoadError("");
      try {
        const result = await (refresh ? setup.refresh({}) : setup.status({}));
        setAgents(result.agents);
        setInstalls(new Map(result.installs?.map((run) => [run.agentId, run])));
        for (const agent of result.agents) void inspect(agent);
      } catch (e) {
        setLoadError(problem(e, copy.failedLoad));
      } finally {
        setLoading(false);
      }
    },
    [setup, inspect],
  );
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) void load(false);
    });
    const unsubscribe = setup.subscribe((event) => {
      if (event.type === "agent") {
        const { agent } = event;
        setAgents((before) => {
          if (!before) return before;
          const index = before.findIndex((a) => a.agentId === agent.agentId);
          return index < 0 ? [...before, agent] : before.with(index, agent);
        });
        return;
      }
      const { agentId: id, phase } = event;
      setInstalls((before) => {
        const next = new Map(before);
        if (phase === "failed" || phase === "done" || phase === "cancelled") next.delete(id);
        else next.set(id, event);
        return next;
      });
      if (phase === "failed") error(id, problem(event.code, copy.failedInstall));
      if (phase === "starting" || phase === "cancelled") error(id, "");
      if (phase === "done")
        void act(id, copy.checking, copy.failedInspect, () => request(id, { type: "inspect" }));
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [setup, load, act, error, request]);

  async function install(items: SetupAgent[]) {
    for (const { agentId } of items) {
      const runId = crypto.randomUUID();
      const event: InstallProgress = { type: "install", agentId, runId, phase: "starting" };
      setInstalls((before) => new Map(before).set(agentId, event));
      try {
        await setup.install({ agentId, runId });
      } catch (e) {
        setInstalls((before) => {
          if (before.get(agentId)?.runId !== runId) return before;
          const next = new Map(before);
          next.delete(agentId);
          return next;
        });
        if (!e || typeof e !== "object" || !("code" in e && e.code === "cancelled"))
          setErrors((before) =>
            before.get(agentId)
              ? before
              : new Map(before).set(agentId, problem(e, copy.failedInstall)),
          );
        break;
      }
    }
  }
  const configure = async (input: Parameters<typeof setup.configure>[0]) => {
    const next = await setup.configure(input);
    if (next.enabled && next.state === "ready") {
      try {
        await request(next.agentId, { type: "inspect" });
      } catch {
        error(next.agentId, copy.failedInspect);
      }
    }
  };
  return {
    agents,
    completed,
    engineAgents,
    installs,
    busy,
    errors,
    loading,
    loadError,
    load,
    error,
    act,
    request,
    inspect,
    install,
    configure,
  };
}
export type View = ReturnType<typeof useSetup>;
