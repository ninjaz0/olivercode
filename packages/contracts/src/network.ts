import { z } from "zod";
import { none, time } from "./service.ts";

export const proxySites = {
  codex: "Codex",
  claude: "Claude Code",
  anti: "Antigravity",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
  kiro: "Kiro",
  grok: "Grok",
  cursor: "Cursor",
  pi: "Pi",
  muse: "Muse Code",
  fx: "fx",
  qwen: "Qwen Code",
  kimi: "Kimi Code",
  buddy: "CodeBuddy",
  trae: "Trae",
};
const mode = z.enum(["system", "direct", "manual"]);
const selection = z.strictObject({ mode, address: z.string().max(4096).optional() });
const state = z.strictObject({
  mode,
  address: z.string().optional(),
  storage: z.enum(["encrypted", "memory", "missing"]).optional(),
  inherited: z.boolean(),
});
export type ProxySelection = z.infer<typeof selection>;
export type ProxyState = z.infer<typeof state>;
const check = z.strictObject({
  site: z.string(),
  route: z.string(),
  ms: time,
  result: z.enum(["ok", "offline", "auth", "timeout", "certificate", "blocked"]),
});
export type ProxyCheck = z.infer<typeof check>;
export const NetworkMethods = {
  getProxy: { input: none, output: state },
  setProxy: { input: selection, output: state },
  testProxy: {
    input: selection.extend({
      sites: z.array(z.enum(Object.keys(proxySites) as (keyof typeof proxySites)[])).max(20),
    }),
    output: z.array(check),
  },
};

// Shared by the form and the host. A proxy URL has an authority only.
export function parseProxy(value: string) {
  const input = value.trim();
  if (!input || /[\s\\?#\p{Cc}]/u.test(input)) return;
  if (!input.includes("://") && !/:\d+\/?$/.test(input)) return;
  const raw = input.includes("://") ? input : `http://${input}`;
  const url = URL.parse(raw);
  if (
    !url ||
    !/^(?:https?|socks(?:4a?|5h?)?):$/.test(url.protocol) ||
    !url.hostname ||
    url.port === "0" ||
    !/^[a-z0-9]+:\/\/[^/]+\/?$/i.test(raw) ||
    /:$/.test(raw.replace(/\/$/, "")) ||
    (!url.username && raw.includes("@"))
  )
    return;
  try {
    for (const item of [url.username, url.password]) {
      const decoded = decodeURIComponent(item);
      if (
        /[\p{Cc}]/u.test(decoded) ||
        (url.protocol.startsWith("socks") && new TextEncoder().encode(decoded).length > 255)
      )
        return;
    }
    if (url.protocol.startsWith("socks") && !url.port) url.port = "1080";
    return url;
  } catch {
    return;
  }
}
