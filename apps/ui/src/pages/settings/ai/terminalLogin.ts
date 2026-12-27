import type { AppClient, EnginePort, TerminalInfo } from "@olivercode/contracts";
import { issue } from "../../../composer/model.ts";
import { errorCode, words } from "../../../composer/text.ts";
import { copy } from "./text.ts";

type Terminal = AppClient["terminal"];
export interface LoginWindow {
  state: "terminal";
  phase: "opening" | "running" | "checking" | "failed" | "closing";
  info?: TerminalInfo;
  error?: string;
  close: () => Promise<void>;
  retry: () => Promise<void>;
}

// A command can exit before login() returns, and the view can change while it runs.
// Keep the subscription with the attempt, independent of the lifetime of the console.
export function openLoginWindow(
  engine: EnginePort,
  terminal: Terminal,
  agentId: string,
  publish: (value?: LoginWindow | { state: "done" }) => void,
) {
  const terminalId = crypto.randomUUID();
  let phase: LoginWindow["phase"] = "opening";
  let info: TerminalInfo | undefined;
  let closed = false;
  let disposed = false;
  function show(next: LoginWindow["phase"], error?: string) {
    phase = next;
    publish({
      state: "terminal",
      phase,
      info,
      error,
      close: () => finish("cancel"),
      retry: () => finish("retry"),
    });
  }
  async function finish(action: "done" | "cancel" | "retry") {
    if (disposed || phase === "closing" || (action === "retry" && phase !== "failed")) return;
    show("closing");
    off();
    // If the window was dismissed mid-startup, close the newly created terminal too.
    await started;
    if (!closed && info) {
      try {
        await terminal.close({ terminalId });
      } catch (error) {
        if (errorCode(error) !== "terminal_missing") {
          show("failed", copy.failedCloseWindow);
          return;
        }
      }
    }
    disposed = true;
    if (action === "retry") openLoginWindow(engine, terminal, agentId, publish);
    else publish(action === "done" ? { state: "done" } : undefined);
  }
  async function inspect() {
    show("checking");
    try {
      const result = await issue(engine, { type: "inspect", agentId });
      if (phase !== "checking") return;
      if (result.status !== "done") throw new Error("invalid_response");
      const reply = await engine.request({ type: "agents" });
      if (phase !== "checking") return;
      const status =
        reply.type === "agents" && reply.agents.find((a) => a.status.agentId === agentId)?.status;
      if (status && status.installed !== false && status.login === "authenticated") {
        await finish("done");
        return;
      }
      show("failed", copy.loginIncomplete);
    } catch (error) {
      if (phase === "checking") show("failed", failure(error, copy.failedLoginCheck));
    }
  }
  function receive(value: TerminalInfo) {
    if (value.terminalId !== terminalId || value.loginAgentId !== agentId || closed) return;
    if (phase !== "opening" && phase !== "running" && phase !== "closing") return;
    info = value;
    if (phase === "closing") return;
    if (value.running) show("running");
    else void inspect();
  }
  const off = terminal.subscribe((event) => {
    if (event.type === "terminal") receive(event.terminal);
    if (event.type === "closed" && event.terminalId === terminalId) {
      closed = true;
      info = undefined;
      if (phase === "opening" || phase === "running") void inspect();
    }
  });
  const started = Promise.resolve().then(async () => {
    if (phase === "closing") return;
    try {
      const value = await terminal.login({ terminalId, agentId, cols: 88, rows: 20 });
      if (value.terminalId !== terminalId || value.loginAgentId !== agentId)
        throw new Error("invalid_response");
      if (!info) receive(value);
    } catch (error) {
      if (phase === "opening") show("failed", failure(error, copy.failedOpenWindow));
    }
  });
  show("opening");
}

function failure(error: unknown, fallback: string) {
  switch (errorCode(error)) {
    case "startup_timeout":
      return words.startupTimeout;
    case "not_installed":
      return words.notInstalled;
    default:
      return fallback;
  }
}
