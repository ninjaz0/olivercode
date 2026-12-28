import type { VendorPreferences } from "@olivercode/contracts";

// Translate only structured, known errors. Raw diagnostics may contain
// request contents, local paths or account details and never enter the ledger.
export type FailureReason =
  | "transport_lost"
  | "context_exhausted"
  | "max_tokens"
  | "rate_limited"
  | "policy_denied"
  | "billing_error"
  | "overloaded";

export type AgentMode = "do" | "plan" | "readOnly";
type NativeOptions = Record<string, string>;
export interface SessionModes {
  do: NativeOptions;
  plan?: NativeOptions;
  readOnly?: NativeOptions;
  // Native session-only restrictions. Never taken from task settings.
  readOnlyMeta?: Record<string, unknown>;
  textOnlyMeta?: Record<string, unknown>;
  // Never offer a switch to implementation as an ordinary tool permission.
  exit?: { allow: string[]; reject: string; interrupts?: boolean };
}

export interface Launch {
  driverId?: string;
  vendor?: VendorPreferences;
  kiroMode?: string;
  piRoot?: string;
  id: string;
  mcp?: boolean;
  // Only for AIs the user added.
  name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  // Desktop supplies a complete per-instance environment. Never merge host aliases into it.
  isolatedEnv?: boolean;
  // Local trial or exact session/set_config_option receipts scoped to this login.
  extraModels?: string[];
  restricted?: boolean;
  modes?: SessionModes;
  loginMethods?: string[];
  failures?: { field: string; reasons: Record<string, FailureReason> };
  adapterVersion?: string;
  nativeSuggestions?: boolean;
  minimumCliVersion?: string;
  stopMs?: number;
  requestMs?: number;
  responseMs?: number;
}
export const codex = (cli: string, command = "codex-acp"): Launch => ({
  id: "codex",
  mcp: true,
  command,
  adapterVersion: "2.18.0",
  minimumCliVersion: "0.166.0",
  env: { CODEX_PATH: cli, INITIAL_AGENT_MODE: "read-only" },
  modes: {
    do: { mode: "read-only", collaboration_mode: "default" },
    plan: { mode: "read-only", collaboration_mode: "plan" },
    readOnly: { mode: "read-only", collaboration_mode: "default" },
    exit: { allow: ["implement_plan"], reject: "revise_plan" },
  },
  loginMethods: ["chat-gpt"],
  failures: {
    field: "codexErrorInfo",
    reasons: {
      contextWindowExceeded: "context_exhausted",
      rateLimitExceeded: "rate_limited",
      cyberPolicy: "policy_denied",
      misalignmentPolicyViolation: "policy_denied",
      serverOverloaded: "overloaded",
      httpConnectionFailed: "transport_lost",
      responseStreamConnectionFailed: "transport_lost",
      responseStreamDisconnected: "transport_lost",
      responseTooManyFailedAttempts: "transport_lost",
    },
  },
});
function isolatedClaude(tools: string[]) {
  return {
    claudeCode: {
      options: {
        tools,
        settingSources: [],
        skills: [],
        strictMcpConfig: true,
        allowDangerouslySkipPermissions: false,
        settings: { disableAllHooks: true, useAutoModeDuringPlan: false },
      },
    },
  };
}

export const claude = (cli: string, command = "claude-agent-acp"): Launch => ({
  id: "claude",
  mcp: true,
  command,
  adapterVersion: "0.120.1",
  nativeSuggestions: true,
  minimumCliVersion: "2.1.327",
  env: { CLAUDE_CODE_EXECUTABLE: cli },
  modes: {
    do: { mode: "default" },
    plan: { mode: "plan" },
    readOnly: { mode: "plan" },
    readOnlyMeta: isolatedClaude(["Read", "Glob", "Grep"]),
    textOnlyMeta: isolatedClaude([]),
    exit: {
      allow: ["exit-plan-default", "exit-plan-auto", "exit-plan-accept-edits", "exit-plan-bypass"],
      reject: "reject",
      interrupts: true,
    },
  },
  failures: {
    field: "errorKind",
    reasons: {
      rate_limit: "rate_limited",
      overloaded: "overloaded",
      max_output_tokens: "max_tokens",
      billing_error: "billing_error",
      account_on_hold: "billing_error",
    },
  },
});
