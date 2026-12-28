import { ServiceError } from "@olivercode/contracts";

// Peers have many aliases for approvals, configuration and session selection.
// Accept transport options only. Never rely on a blacklist of known aliases.
const transport = new Set([
  "--acp",
  "--stdio",
  "--no-auto-update",
  "--ask",
  "--no-color",
  "--process-per-session",
]);
export function validateArgs(args: string[], draft = false) {
  if (args.length > 64) throw new ServiceError("invalid_argument");
  for (const [i, arg] of args.entries()) {
    if (
      !arg.trim() ||
      arg.length > 1024 ||
      arg !== arg.trim() ||
      /[\p{Cc}\p{Bidi_Control}%]/u.test(arg)
    )
      throw new ServiceError("invalid_argument");
    if (
      (draft && arg === "--custom") ||
      transport.has(arg) ||
      (arg === "--approval-mode" && args[i + 1] === "default")
    )
      continue;
    if (
      /^(?:run|install|update|upgrade|login|logout|exec|shell|eval|auth|config|resume|continue|fork|prompt|print|allow|auto|trust|connect|start-session)$/i.test(
        arg,
      ) ||
      /https?:|secret|sk-[a-z0-9_-]+|gh[pousr]_|bearer|["']--/i.test(arg) ||
      /^[-/@]|(?:^|[\s=])[-/]|[=]|(?:yolo|skip.?permission|auto.?approv|allow.?all|full.?access|bypass|always.?approv|trust.?all|token|password|api.?key)/i.test(
        arg,
      )
    )
      throw new ServiceError("unsafe_argument");
  }
}

const reserved =
  /^(?:__PROTO__|CONSTRUCTOR|PROTOTYPE|PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_.*|SHELL|COMSPEC|SYSTEMROOT|WINDIR|NODE_.*|ELECTRON_.*|OLIVERCODE_.*|BASH_ENV|ENV|LD_.*|DYLD_.*|PYTHON.*|RUBYOPT|GIT_.*|NPM_.*|GH_CONFIG_DIR|CODEBUDDY_ACP_SERVER_BIN|.*_(?:HOME|DIR|PATH|EXECUTABLE|EXEC|BIN|COMMAND|ARGS|FLAGS|OPTIONS|CONFIG|CONFIG_FILE|AUTH_FILE|AUTO_UPDATE|AUTOUPDATE)|CODEX_PATH|CODEX_HOME|CODEX_CONFIG|DEFAULT_AUTH_REQUEST|INITIAL_AGENT_MODE|CLAUDE_CODE_EXECUTABLE|CLAUDE_CONFIG_DIR|CLAUDE_AGENT_.*|APP_SERVER_LOGS|.*(?:APPROV|PERMISSION|BYPASS|YOLO|SANDBOX|AUTO_REVIEW|TRUST|CONFIG_DIR|CONFIG_HOME|_SESSION|_PROFILE).*)$/i;
export function validateVariables(env: Record<string, string>) {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    const k = key.toUpperCase();
    if (
      !/^[a-z_][a-z0-9_]{0,127}$/i.test(key) ||
      value.includes("\0") ||
      value.length > 131072 ||
      seen.has(k) ||
      reserved.test(k)
    )
      throw new ServiceError("invalid_environment");
    seen.add(k);
  }
}

export function mergeEnvironment(...parts: Record<string, string>[]) {
  const index = new Map<string, [string, string]>();
  for (const part of parts)
    for (const pair of Object.entries(part)) index.set(pair[0].toUpperCase(), pair);
  return Object.fromEntries(index.values());
}
