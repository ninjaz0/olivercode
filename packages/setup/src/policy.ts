import { ServiceError } from "@olivercode/contracts";

// Built-in transports are already covered by the selected vendor. Other
// options must be explicitly approved on the desktop, including their values.
const transport = new Set([
  "--acp",
  "--stdio",
  "--no-auto-update",
  "--ask",
  "--no-color",
  "--process-per-session",
]);
const blocked =
  /^(?:run|install|update|upgrade|login|logout|exec|shell|eval|auth|config|resume|continue|fork|prompt|print|allow|auto|trust|connect|start-session|yes|y|c|p|r|s|a|f|dangerous|force|sandbox|mode|tools?|add-dir|system-prompt|profile|model|rules|settings|session|args|env|mcp|extensions?|no-ask|ignore|no-confirm|no-prompt|all)(?:-|$)|(?:yolo|skip.*(?:permission|approv|confirm|safety)|approv|allow.*(?:all|tool)|full-?access|bypass|trust|permission|sandbox|dangerous|disable.*(?:safe|check)|auto-?(?:run|edit|accept|review)|config|session|profile|override|unrestricted)/i;

export function validateArgs(args: string[], _draft = false) {
  if (args.length > 64) throw new ServiceError("invalid_argument");
  const unknown: string[] = [];
  let option = false;
  for (const [i, arg] of args.entries()) {
    if (
      !arg.trim() ||
      arg.length > 1024 ||
      arg !== arg.trim() ||
      /[\p{Cc}\p{Bidi_Control}%]/u.test(arg)
    )
      throw new ServiceError("invalid_argument");
    if (
      transport.has(arg) ||
      (arg === "--approval-mode" && args[i + 1] === "default") ||
      (arg === "default" && args[i - 1] === "--approval-mode")
    ) {
      option = false;
      continue;
    }
    if (
      /(?:https?:|secret|sk-[a-z0-9_-]+|gh[pousr]_|github_pat_|bearer|token|password|passphrase|api.?key|access.?key|client.?key|authorization|credential|eyJ[A-Za-z0-9_-]{10,}\.|(?:^|=)[a-z\d_+/-]{36,}={0,2}$)/i.test(
        arg,
      )
    )
      throw new ServiceError("secret_argument");
    const flag = arg.startsWith("-");
    const key = arg.split("=")[0]?.replace(/^-+/, "").replaceAll("_", "-") ?? "";
    if (
      (flag && /^agent(?:-|$)/i.test(key)) ||
      blocked.test(key) ||
      /^[/@]|[\s="'\x60][-/]|\$\(/.test(arg) ||
      (flag && /[|;&<>$\x60]/.test(arg)) ||
      (flag ? !/^--?[a-z][a-z0-9._-]*(?:=[^=]+)?$/i.test(arg) : arg.includes("="))
    )
      throw new ServiceError("unsafe_argument");
    if (flag) option = true;
    if (option) unknown.push(arg);
  }
  return unknown;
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
