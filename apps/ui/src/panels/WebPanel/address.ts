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

const engines = {
  bing: "https://www.bing.com/search?q={q}",
  baidu: "https://www.baidu.com/s?wd={q}",
  google: "https://www.google.com/search?q={q}",
};
export function validSearch(pattern: string) {
  if (pattern.split("{q}").length !== 2 || /[\s\p{Cc}\p{Cf}]/u.test(pattern)) return false;
  try {
    const test = new URL(pattern.replace("{q}", "test"));
    return (
      test.protocol === "https:" &&
      !test.username &&
      !test.password &&
      !test.hash &&
      new URL(pattern.replace("{q}", "other")).origin === test.origin &&
      test.href !== new URL(pattern.replace("{q}", "other")).href
    );
  } catch {
    return false;
  }
}
// Never send a malformed URL, local path or an address with credentials to a search engine.
export function searchUrl(
  input: string,
  settings: { engine: keyof typeof engines | "custom"; custom: string },
) {
  const text = input.trim();
  if (
    !text ||
    text.length > 500 ||
    /[\\/:@?#=\p{Cc}\p{Cf}]/u.test(text) ||
    /^([.~]|localhost\b|127\.)/i.test(text)
  )
    return;
  const pattern = settings.engine === "custom" ? settings.custom : engines[settings.engine];
  if (validSearch(pattern)) return webAddress(pattern.replace("{q}", encodeURIComponent(text)));
}
export function linkRoute(url: string, taskId: string | undefined, links: "app" | "system") {
  if (links === "app" && taskId && /^https?:\/\//i.test(url) && webAddress(url))
    return { page: "task", taskId, panel: "web", path: url } as const;
}
