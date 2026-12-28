import type { AppSettings, Capabilities, Turn } from "./index.ts";

// ACP supplies token counts, not a server expiration time. The selected
// lifetime is a local estimate only, never a change to the provider's billing.
export function cacheWindow(
  turn: Turn,
  ttl: Capabilities["claudeCache"],
  policy: AppSettings["cachePolicy"],
) {
  if (!ttl || !turn.cache?.warm || policy === "off") return;
  const hour = ttl === "1h" || (ttl === "unknown" && policy === "auto1h");
  const automatic = policy === (hour ? "auto1h" : "auto5m");
  const start = turn.backedUpAt ?? turn.startedAt;
  return {
    automatic,
    alertAt: start + (hour ? 54 : 4) * 60_000,
    expiresAt: start + (hour ? 60 : 5) * 60_000,
    uncertain: ttl === "unknown" && !automatic,
  };
}
