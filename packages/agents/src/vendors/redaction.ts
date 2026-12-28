import type { AgentEvent, AgentSink } from "../port.ts";

// Untrusted program output can echo its environment or a login redirect. Never
// forward those verbatim to the status cache, ledger, UI or error handler.
export function redact<T>(data: T, secrets: string[]): T {
  const clean = (value: unknown, field?: string): unknown => {
    if (typeof value === "string") {
      let result = value
        .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]+/gi, (url, path: string) =>
          /auth|login|sign[-_]?in|callback|verify|device|sso|token/i.test(path) ||
          /[?&#](?:code|state|ticket|key|(?:[\w-]+_)?token|signature|session|secret|password)=/i.test(
            url,
          )
            ? path
            : url,
        )
        .replace(/\bBearer\s+[^\s]+/gi, "[已隐藏]")
        .replace(
          /\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]{12,}|github_pat_[a-z0-9_]{12,})/gi,
          "[已隐藏]",
        );
      for (const secret of secrets) {
        if (!secret) continue;
        if (secret.length >= 4 || field === "text" || field === "markdown")
          result = result.replaceAll(secret, "[已隐藏]");
        else if (result === secret) result = "[已隐藏]";
      }
      return result;
    }
    if (Array.isArray(value)) return value.map((v) => clean(v));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, k)]));
    return value;
  };
  return clean(data) as T;
}

// Keep only a suffix that could turn into a credential on the next ACP chunk.
// Regular text can still stream without waiting for the message to finish.
const prefixes = [
  "http://",
  "https://",
  "bearer",
  "sk-",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
];
const openToken =
  /(?:https?:\/\/\S*|\bBearer(?:\s+\S*)?|\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]*)$/i;
function boundary(text: string, secrets: string[]) {
  let at = openToken.exec(text)?.index ?? text.length;
  for (const prefix of prefixes) {
    const tail = text.slice(1 - prefix.length).toLowerCase();
    for (let n = tail.length; n > 0; n--)
      if (prefix.startsWith(tail.slice(-n))) {
        at = Math.min(at, text.length - n);
        break;
      }
  }
  for (const secret of secrets) {
    if (secret.length < 2) continue;
    // Hold complete matches here as well if another token crosses their end.
    const first = secret.charAt(0);
    let i = text.indexOf(first, Math.max(0, at - secret.length));
    while (i >= 0 && i < at) {
      if (secret.startsWith(text.slice(i)) || text.startsWith(secret, i)) {
        at = i;
        break;
      }
      i = text.indexOf(first, i + 1);
    }
  }
  return at;
}

type Chunk = Extract<AgentEvent, { type: "message" }>;
export function protectOutput(emit: AgentSink, secrets: string[]): AgentSink {
  let pending: Chunk | undefined;
  let received: boolean | undefined;
  let discard = false;
  // A secret handed over during the turn joins the same list.
  const longest = () => secrets.reduce((n, s) => Math.max(n, s.length), 8192);
  const terminal = new Map<string, string | null>();
  const live = new Set<string>();
  return (event, draining) => {
    if (event.type === "tool" && event.backgroundCommand) {
      if (event.status === "in_progress") live.add(event.toolCallId);
      else live.delete(event.toolCallId);
    }
    if (event.type === "end") {
      for (const [toolCallId, text] of terminal) {
        // The turn can end between two chunks of a still-running service.
        if (live.has(toolCallId)) continue;
        if (text)
          emit(
            redact({ type: "output", toolCallId, text, append: true } as const, secrets),
            draining,
          );
        terminal.delete(toolCallId);
      }
    }
    if (event.type === "output") {
      // A credential can span terminal deltas just like assistant chunks.
      const key = event.toolCallId;
      const old = event.append ? terminal.get(key) : undefined;
      let text = (old ?? "") + event.text;
      if (old === null) {
        const at = text.search(/\s/);
        if (at < 0) return;
        text = text.slice(at);
      }
      const at = boundary(text, secrets);
      const tail = text.slice(at);
      terminal.delete(key);
      if (tail) terminal.set(key, tail.length > longest() ? null : tail);
      if (terminal.size > 64) terminal.delete(terminal.keys().next().value ?? "");
      const ready = text.slice(0, at) + (tail.length > longest() ? "[已隐藏]" : "");
      if (ready || !event.append) emit(redact({ ...event, text: ready }, secrets), draining);
      return;
    }
    if (
      event.type === "end" ||
      (event.type === "message" &&
        pending &&
        (pending.role !== event.role || pending.messageId !== event.messageId))
    ) {
      if (pending) emit(redact(pending, secrets), received);
      pending = undefined;
      discard = false;
    }
    if (event.type !== "message") return emit(redact(event, secrets), draining);
    let text = (pending?.text ?? "") + event.text;
    if (discard) {
      const end = text.search(/\s/);
      if (end < 0) return;
      text = text.slice(end);
      discard = false;
    }
    const at = boundary(text, secrets);
    const tail = text.slice(at);
    received = draining;
    discard = tail.length > longest();
    pending = tail && !discard ? { ...event, text: tail } : undefined;
    const ready = text.slice(0, at) + (discard ? "[已隐藏]" : "");
    if (ready) emit(redact({ ...event, text: ready }, secrets), draining);
  };
}
