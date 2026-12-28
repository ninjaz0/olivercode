import type { AgentStatus, AppClient, EnginePort } from "@olivercode/contracts";
import { useSyncExternalStore } from "react";
import { go } from "../../../app/route.ts";
import { issue } from "../../../composer/model.ts";
import { errorCode, words } from "../../../composer/text.ts";
import { type LoginWindow, openLoginWindow } from "./terminalLogin.ts";
import { copy } from "./text.ts";

export function openAgent(agentId: string) {
  go({ page: "settings", section: `ai/agent/${agentId}` });
}

export function loginMethod(terminalLogin: boolean, status?: AgentStatus, preferred?: string) {
  if (preferred && preferred !== "default") {
    if (preferred === "terminal" && terminalLogin) return { type: "terminal" } as const;
    if (status?.loginMethods.some((m) => m.id === preferred))
      return { type: "browser", methodId: preferred } as const;
    return;
  }
  if (terminalLogin) return { type: "terminal" } as const;
  const first = status?.loginMethods[0];
  if (first) return { type: "browser", methodId: first.id } as const;
}
export type LoginMethod = NonNullable<ReturnType<typeof loginMethod>>;

export type AccountAction = "inspect" | "refresh_quota" | "logout" | "login";
export interface Failure {
  message: string;
  label: string;
  next: "settings" | "retry";
}
export function accountFailure(action: "login", error: unknown): Failure;
export function accountFailure(
  action: AccountAction,
  error: unknown,
): Failure | "unknown" | undefined;
export function accountFailure(action: AccountAction, error: unknown) {
  const code = errorCode(error);
  if (code === "not_installed")
    return { message: words.notInstalled, label: copy.openSettings, next: "settings" } as const;
  if (code === "startup_timeout")
    return { message: words.startupTimeout, label: copy.tryAgain, next: "retry" } as const;
  if (action === "login") {
    const timeout = code === "timeout" || code === "login_timeout";
    return {
      message: timeout ? words.loginTimeout : copy.failedLogin,
      label: copy.retryLogin,
      next: "retry",
    } as const;
  }
  if (code === "timeout" && (action === "inspect" || action === "refresh_quota")) return "unknown";
}
type Login =
  | LoginWindow
  | { state: "pending"; commandId: string; cancelling: boolean; cancelFailed?: boolean }
  | { state: "cancelled"; commandId: string }
  | { state: "failed"; methodId: string; failure: Failure }
  | { state: "done" };

export function loggingIn(login?: Login) {
  return login?.state === "pending" || login?.state === "terminal";
}

// A sign-in can outlive every mounted page. Only the matching command may finish it.
class Logins {
  private readonly engine: EnginePort;
  private readonly listeners = new Set<() => void>();
  private state = new Map<string, Login>();
  constructor(engine: EnginePort) {
    this.engine = engine;
  }
  get = (): ReadonlyMap<string, Login> => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(id: string, login?: Login) {
    this.state = new Map(this.state);
    if (login) this.state.set(id, login);
    else this.state.delete(id);
    for (const fn of this.listeners) fn();
  }
  clear(id: string) {
    if (this.state.has(id) && !loggingIn(this.state.get(id))) this.set(id);
  }
  signIn(agentId: string, method: LoginMethod, terminal: AppClient["terminal"]) {
    if (loggingIn(this.state.get(agentId))) return;
    if (method.type === "terminal")
      openLoginWindow(this.engine, terminal, agentId, (value) => this.set(agentId, value));
    else void this.start(agentId, method.methodId);
  }
  wait(agentId: string, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const check = () => {
        const current = this.state.get(agentId);
        if (!signal.aborted && loggingIn(current)) return;
        off();
        signal.removeEventListener("abort", check);
        resolve(!signal.aborted && current?.state === "done");
      };
      const off = this.subscribe(check);
      signal.addEventListener("abort", check, { once: true });
      check();
    });
  }
  async start(agentId: string, methodId: string) {
    if (loggingIn(this.state.get(agentId))) return;
    const commandId = crypto.randomUUID();
    this.set(agentId, { state: "pending", commandId, cancelling: false });
    try {
      const r = await issue(this.engine, { type: "login", agentId, methodId }, commandId);
      if (r.status !== "done") throw new Error("invalid_response");
      const current = this.state.get(agentId);
      if (current && "commandId" in current && current.commandId === commandId)
        this.set(agentId, { state: "done" });
    } catch (error) {
      const current = this.state.get(agentId);
      if (!current || !("commandId" in current) || current.commandId !== commandId) return;
      if (current.state === "cancelled" || current.cancelling || errorCode(error) === "cancelled") {
        this.set(agentId);
        return;
      }
      this.set(agentId, { state: "failed", methodId, failure: accountFailure("login", error) });
    }
  }
  async cancel(agentId: string) {
    const login = this.state.get(agentId);
    if (login?.state === "terminal") return login.close();
    if (login?.state !== "pending" || login.cancelling) return;
    const { commandId } = login;
    const cancelling = { ...login, cancelling: true, cancelFailed: false };
    this.set(agentId, cancelling);
    try {
      const r = await issue(this.engine, { type: "cancel_login", loginCommandId: commandId });
      if (r.status !== "done") throw new Error("invalid_response");
      // The original receipt may still report success if sign-in won the race.
      if (this.state.get(agentId) === cancelling)
        this.set(agentId, { state: "cancelled", commandId });
    } catch {
      if (this.state.get(agentId) === cancelling)
        this.set(agentId, { ...login, cancelFailed: true });
    }
  }
}

const stores = new WeakMap<EnginePort, Logins>();
export function loginsFor(engine: EnginePort) {
  let store = stores.get(engine);
  if (!store) {
    store = new Logins(engine);
    stores.set(engine, store);
  }
  return store;
}
export function useLogins(engine: EnginePort) {
  const logins = loginsFor(engine);
  return { logins, states: useSyncExternalStore(logins.subscribe, logins.get) };
}
