import type { TerminalInfo } from "@olivercode/contracts";
export function webAddress(input: string, local = false) {
  try {
    const value = input.trim();
    if (/[\p{Cc}\p{Bidi_Control}]/u.test(value)) return;
    const address = new URL(
      /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(value) ? `http://${value}` : value,
    );
    if (!["http:", "https:"].includes(address.protocol) || address.username || address.password)
      return;
    if (local && !["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)) return;
    return address.href;
  } catch {
    return;
  }
}

export function previewAddress(sessions?: readonly Pick<TerminalInfo, "running" | "urls">[]) {
  if (!sessions) return;
  for (const session of sessions) {
    if (!session.running) continue;
    for (const raw of session.urls) {
      const url = webAddress(raw, true);
      if (url) return url;
    }
  }
}
