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

export interface Launch {
  id: string;
  // Only for AIs the user added.
  name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  // Built-in adapters negotiate a manual mode independently of task policy.
  permissionMode?: string;
  loginMethods?: string[];
  failures?: { field: string; reasons: Record<string, FailureReason> };
  adapterVersion?: string;
  minimumCliVersion?: string;
  stopMs?: number;
  requestMs?: number;
}
export const codex = (cli: string, command = "codex-acp"): Launch => ({
  id: "codex",
  command,
  adapterVersion: "2.18.0",
  minimumCliVersion: "0.166.0",
  env: { CODEX_PATH: cli, INITIAL_AGENT_MODE: "read-only" },
  permissionMode: "read-only",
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
export const claude = (cli: string, command = "claude-agent-acp"): Launch => ({
  id: "claude",
  command,
  adapterVersion: "0.120.1",
  minimumCliVersion: "2.1.327",
  env: { CLAUDE_CODE_EXECUTABLE: cli },
  permissionMode: "default",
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
