import type {
  AgentStatus,
  InstallProgress,
  SetupAgent,
  UpdatePreferences,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useApp, useStore } from "../../../app/store.ts";
import { issue } from "../../../composer/model.ts";
import {
  type AccountAction,
  accountFailure,
  type Failure,
  type LoginMethod,
  loggingIn,
  loginMethod,
  useLogins,
} from "./login.ts";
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
        ((!agent.terminalLogin && !status.loginMethods.length) || loginCompleted)))
  );
}

type Operation = Exclude<AccountAction, "login">;
type Unavailable = { status: AgentStatus; login: boolean };

export function useSetup() {
  const { setup, engine, terminal } = useClient();
  const store = useStore();
  const records = useApp((s) => s.agents);
  const { logins, states } = useLogins(engine);
  const [unavailable, setUnavailable] = useState(new Map<string, Unavailable>());
  const [failures, setFailures] = useState(
    new Map<string, { failure: Failure; action: Operation }>(),
  );
  const [agents, setAgents] = useState<SetupAgent[]>();
  const [updates, setUpdates] = useState<UpdatePreferences>();
  const [installs, setInstalls] = useState(new Map<string, InstallProgress>());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [localErrors, setErrors] = useState(new Map<string, string>());
  const [localBusy, setBusy] = useState(new Map<string, string>());
  const batch = useRef<AbortController | undefined>(undefined);
  const [batchActive, setBatchActive] = useState(false);
  const batchRuns = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const error = useCallback((id: string, text: string) => {
    setErrors((before) => new Map(before).set(id, text));
  }, []);
  const act = useCallback(
    async (id: string, label: string, fallback: string, work: () => Promise<void>) => {
      if (pending.current.has(id) || loggingIn(logins.get().get(id))) return;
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
    [error, logins],
  );
  const clearFailure = useCallback((id: string) => {
    setFailures((before) => {
      if (!before.has(id)) return before;
      const next = new Map(before);
      next.delete(id);
      return next;
    });
  }, []);
  const request = useCallback(
    async (agentId: string, action: Operation) => {
      clearFailure(agentId);
      try {
        const r = await issue(engine, { type: action, agentId });
        if (r.status !== "done") throw new Error("invalid_response");
        if (action === "logout") logins.clear(agentId);
      } catch (error) {
        const failure = accountFailure(action, error);
        if (failure === "unknown" && action !== "logout") {
          // Hide stale data until the next agent event, even if the probe sent none.
          const status = store.get().agents.get(agentId)?.status;
          if (status)
            setUnavailable((before) => {
              const last = before.get(agentId);
              const login = action === "inspect" || (last?.status === status && last.login);
              return new Map(before).set(agentId, { status, login });
            });
        } else if (failure && failure !== "unknown") {
          setFailures((before) => new Map(before).set(agentId, { failure, action }));
        } else throw error;
      }
    },
    [engine, logins, store, clearFailure],
  );
  const perform = useCallback(
    (id: string, action: Operation) => {
      const fallback = {
        inspect: copy.failedInspect,
        refresh_quota: copy.failedQuota,
        logout: copy.failedLogout,
      };
      return act(id, action === "logout" ? copy.loggingOut : copy.checking, fallback[action], () =>
        request(id, action),
      );
    },
    [act, request],
  );
  const inspect = useCallback(
    (a: SetupAgent) => {
      if (a.state === "ready" && a.enabled) return perform(a.agentId, "inspect");
    },
    [perform],
  );

  const load = useCallback(
    async (refresh: boolean) => {
      setLoading(true);
      setLoadError("");
      try {
        const result = await (refresh ? setup.refresh({}) : setup.status({}));
        setAgents(result.agents);
        setUpdates(result.updates);
        setInstalls(new Map(result.installs?.map((run) => [run.agentId, run])));
        for (const agent of result.agents) {
          if (refresh && logins.get().get(agent.agentId)?.state === "failed")
            logins.clear(agent.agentId);
          void inspect(agent);
        }
      } catch (e) {
        setLoadError(problem(e, copy.failedLoad));
      } finally {
        setLoading(false);
      }
    },
    [setup, inspect, logins],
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
      if (phase === "done") {
        logins.clear(id);
        if (!batchRuns.current.delete(event.runId)) void perform(id, "inspect");
      }
    });
    return () => {
      alive = false;
      batch.current?.abort();
      unsubscribe();
    };
  }, [setup, load, perform, error, logins]);

  async function install(items: SetupAgent[], plans: { planId?: string }[], signal?: AbortSignal) {
    for (const [index, { agentId }] of items.entries()) {
      if (signal?.aborted) return false;
      const runId = crypto.randomUUID();
      if (signal) batchRuns.current.add(runId);
      const event: InstallProgress = { type: "install", agentId, runId, phase: "starting" };
      setInstalls((before) => new Map(before).set(agentId, event));
      try {
        await setup.install({ agentId, runId, planId: plans[index]?.planId });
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
        batchRuns.current.delete(runId);
        return false;
      }
    }
    return true;
  }
  async function setupBatch(items: SetupAgent[], plans: { planId?: string }[]) {
    if (batch.current) return;
    const control = new AbortController();
    const { signal } = control;
    batch.current = control;
    setBatchActive(true);
    try {
      // Finish all approved installs before waiting for a person to log in.
      if (!(await install(items, plans, signal)) || signal.aborted) return;
      for (const { agentId: id } of items) {
        if (signal.aborted) return;
        try {
          const agent = (await setup.status({})).agents.find((a) => a.agentId === id);
          if (signal.aborted) return;
          if (!agent?.enabled || agent.state !== "ready") continue;
          if (!(await inspect(agent)) || signal.aborted) return;
          const result = await engine.request({ type: "agents" });
          if (signal.aborted || result.type !== "agents") return;
          const status = result.agents.find((a) => a.status.agentId === id)?.status;
          if (usable(agent, status)) continue;
          const method = loginMethod(agent.terminalLogin, status, agent.loginMethod);
          if (!method || status?.installed === false) {
            error(id, copy.failedInspect);
            return;
          }
          if ([...logins.get().values()].some(loggingIn)) return;
          startLogin(id, method);
          if (!(await logins.wait(id, signal))) return;
        } catch {
          error(id, copy.failedInspect);
          return;
        }
      }
    } finally {
      batch.current = undefined;
      setBatchActive(false);
    }
  }
  const configure = async (input: Parameters<typeof setup.configure>[0]) => {
    const next = await setup.configure(input);
    logins.clear(next.agentId);
    clearFailure(next.agentId);
    if (next.enabled && next.state === "ready") {
      try {
        await request(next.agentId, "inspect");
      } catch {
        error(next.agentId, copy.failedInspect);
      }
    }
  };
  function startLogin(id: string, method: LoginMethod) {
    error(id, "");
    clearFailure(id);
    logins.signIn(id, method, terminal);
  }
  const engineAgents = new Map(records);
  for (const [id, { status, login }] of unavailable) {
    if (status === records.get(id)?.status)
      engineAgents.set(id, {
        status: login ? { ...status, login: "unknown" } : status,
        quota: { kind: "unknown" },
      });
  }
  const busy = new Map(localBusy);
  const errors = new Map(localErrors);
  const completed = new Set<string>();
  const recovery = new Map<string, Failure & { retry: () => void }>();
  for (const [id, { failure, action }] of failures)
    recovery.set(id, { ...failure, retry: () => void perform(id, action) });
  for (const [id, login] of states) {
    if (loggingIn(login)) {
      busy.set(id, copy.loggingIn);
      if (login.state === "pending" && login.cancelFailed) errors.set(id, copy.failedCancelLogin);
    } else if (login.state === "done") completed.add(id);
    else if (login.state === "failed" && records.get(id)?.status.login !== "authenticated")
      recovery.set(id, {
        ...login.failure,
        retry: () => startLogin(id, { type: "browser", methodId: login.methodId }),
      });
  }
  for (const [id, failure] of recovery) if (!errors.get(id)) errors.set(id, failure.message);
  return {
    agents,
    updates,
    async preferences(input: UpdatePreferences) {
      await act("updates", copy.saving, copy.failedSave, async () =>
        setUpdates(await setup.updatePreferences(input)),
      );
    },
    async checkUpdates(agentId?: string) {
      await act(agentId ?? "updates", copy.checking, copy.updateState.failed, async () => {
        await setup.checkUpdates({ agentId });
      });
    },
    completed,
    logins,
    states,
    startLogin,
    recovery,
    engineAgents,
    installs,
    busy,
    errors,
    loading,
    loadError,
    load,
    error,
    act,
    perform,
    inspect,
    install,
    batchActive,
    setupBatch,
    endBatch: () => batch.current?.abort(),
    configure,
  };
}
export type View = ReturnType<typeof useSetup>;
