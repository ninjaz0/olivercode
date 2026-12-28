import { join } from "node:path";
import { z } from "zod";
import { isWeb } from "../policy.ts";
import { atomic, readJson } from "../storage.ts";

const entry = z.strictObject({
  taskId: z.string().min(1),
  url: z.string().max(8192),
  title: z.string().max(160),
});
type Entry = z.infer<typeof entry>;
export const maxTabs = 64;
export const maxLive = 5;
export const maxVisible = 4;
export const idleMs = 5 * 60 * 1000;
export function loopback(url: string) {
  return isWeb(url) && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
}
export function development(url: string) {
  return (
    loopback(url) ||
    (isWeb(url) &&
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[f[cd][0-9a-f]{2}:)/i.test(
        new URL(url).hostname,
      ) &&
      (/^[\d.]+$/.test(new URL(url).hostname) || new URL(url).hostname.startsWith("[")))
  );
}

export function authentication(address: string) {
  if (!isWeb(address)) return true;
  const url = new URL(address);
  return /(?:^|[./_?&#=-])(?:log[-_]?in|sign[-_]?in|sign[-_]?up|oauth2?|authorize|auth|sso|password|otp|token|callback|checkout|payment|verify|code|secret|session|passkey)(?:[./_?&#=-]|$)/i.test(
    url.hostname + url.pathname + url.search + url.hash,
  );
}

export function bookmark({ taskId, url, title }: Entry) {
  if (!isWeb(url) || (!development(url) && authentication(url))) return;
  const { origin, pathname, searchParams, hash } = new URL(url);
  if (!development(url) && /%(?:2f|3f|23|3b|40)|[;@=]|[\w-]{31,}/i.test(pathname)) return;
  const name = title
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .slice(0, 160);
  let fragment = "";
  try {
    fragment = decodeURIComponent(hash.slice(1));
  } catch {
    return;
  }
  const privateTitle =
    /(?:登录|验证码|密码|https?:|[?&#=]|@|\d{6}|[\w-]{28,})/i.test(name) ||
    (!!fragment && name.includes(fragment)) ||
    [...searchParams.values()].some((value) => value && name.includes(value));
  return { taskId, url: origin + pathname, title: privateTitle ? "" : name };
}

export function history(root: string | undefined, real: boolean) {
  const path = root && join(root, real ? "browser.json" : "browser-demo.json");
  let saved = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let latest: (() => Entry[]) | undefined;
  function flush() {
    clearTimeout(timer);
    if (latest && path) {
      const data = JSON.stringify(latest().flatMap((item) => bookmark(item) ?? []));
      latest = undefined;
      saved = saved.catch(() => {}).then(() => atomic(path, data));
      void saved.catch(() => {});
    }
    return saved;
  }
  return {
    async load() {
      if (!path) return [];
      const rows = await readJson(path, z.array(entry).max(maxTabs), []);
      return rows.flatMap((item) => bookmark(item) ?? []);
    },
    schedule(entries: () => Entry[]) {
      if (!path) return;
      latest = entries;
      clearTimeout(timer);
      timer = setTimeout(flush, 500).unref();
    },
    flush,
  };
}
