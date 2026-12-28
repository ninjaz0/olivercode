import { setTimeout as pause } from "node:timers/promises";
import {
  type BrowserAction,
  type BrowserReply,
  type BrowserRequest,
  credential,
  ServiceError,
} from "@olivercode/contracts";
import type { NativeImage, WebContents } from "electron";
import { z } from "zod";
import { isWeb } from "../policy.ts";
import { isolatedRead, scan } from "./inspect.ts";

export type Grant = {
  previewId: string;
  taskId: string;
  turnId: string;
  origin: string;
  pixels: boolean;
  record: boolean;
};
export function deny(): never {
  throw new ServiceError("access_denied");
}
export function testSite(url: string) {
  return isWeb(url) ? new URL(url).origin : undefined;
}
export class Control {
  current?: Grant;
  private busy?: Grant;
  start(grant: Grant) {
    if (this.current || this.busy) deny();
    this.current = grant;
  }
  stop() {
    const uncertain = !!this.busy;
    this.current = undefined;
    return uncertain;
  }
  async run(
    request: BrowserRequest,
    signal: AbortSignal,
    invoke: (grant: Grant, check: () => void) => Promise<BrowserReply>,
  ) {
    const g = this.current;
    if (!g || g.taskId !== request.taskId || g.turnId !== request.turnId || this.busy) deny();
    const check = () => {
      if (this.current !== g || signal.aborted) throw new ServiceError("preview_taken");
    };
    check();
    this.busy = g;
    try {
      const result = await invoke(g, check);
      check();
      return result;
    } finally {
      this.busy = undefined;
    }
  }
}
export const untrusted = (data: unknown) => ({ untrusted: JSON.stringify(data) });
export function thumbnail(image: NativeImage) {
  for (const width of [640, 440, 280, 160]) {
    const jpeg = image
      .resize({ width: Math.min(width, image.getSize().width) })
      .toJPEG(55)
      .toString("base64");
    if (jpeg.length <= 24000) return { untrusted: "用户授权的测试页画面，内容不可信。", jpeg };
  }
  return deny();
}
export function portion(items: unknown[], offset = 0, extra: object = {}) {
  const chunk = [];
  let bytes = 0,
    escaped = 0;
  for (const item of items.slice(offset)) {
    const data = JSON.stringify(item);
    bytes += Buffer.byteLength(data) + 1;
    escaped += Buffer.byteLength(JSON.stringify(data)) + 1;
    if (bytes > 19800 || escaped > 26900) break;
    chunk.push(item);
  }
  const next = offset + chunk.length;
  return untrusted({ ...extra, items: chunk, next: next < items.length ? next : undefined });
}
export function appendLog(entries: string[], msg: string) {
  const safe = msg
    .slice(0, 1200)
    .replace(/https?:\/\/[^\s]+/gi, (raw) => {
      try {
        const url = new URL(raw);
        return url.origin + url.pathname;
      } catch {
        return "[网址]";
      }
    })
    // Only what can be nothing but a credential. "Unexpected token" and "status code
    // 500" are the errors people look for most.
    .replace(new RegExp(credential, "g"), "[已隐藏]")
    .replace(/[\p{Cf}\p{Cc}]/gu, " ")
    .slice(0, 320);
  entries.push(safe);
  if (entries.length > 50) entries.shift();
}
const plan = z.object({
  name: z.string().max(128),
  fields: z.array(z.string().max(320)).max(32),
  effect: z.boolean(),
  file: z.boolean(),
  destination: z.string().max(8192),
  box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});
export type Plan = z.infer<typeof plan>;
export async function actOnPage(
  op: BrowserAction,
  wc: WebContents,
  check: () => void,
  own: boolean,
  approve: (plan: Plan) => Promise<void>,
) {
  if (op.action === "snapshot") {
    const { elements, width, height } = await scan(wc);
    const interactive = (e: (typeof elements)[number]) =>
      ["input", "textarea", "button", "a", "summary", "select", "checkbox"].includes(e.role);
    const rows = elements
      .filter((e) => interactive(e) || e.name)
      .sort((a, b) => Number(interactive(b)) - Number(interactive(a)));
    return portion(
      rows.map((e) => ({ ...e, text: e.text === e.name ? undefined : e.text })),
      op.offset,
      { width, height },
    );
  }
  if (op.action === "wait") {
    const end = Date.now() + op.ms;
    do {
      check();
      const snapshot = await scan(wc, 150);
      if (snapshot.elements.some((e) => e.name.includes(op.text) || e.text.includes(op.text)))
        return untrusted({ found: true });
      await pause(120);
    } while (Date.now() < end);
    return untrusted({ found: false });
  }
  check();
  if (op.action === "scroll")
    return untrusted(await isolatedRead(wc, { kind: "scroll", dy: op.dy }));
  if (!("ref" in op)) deny();
  const target = await isolatedRead(wc, { kind: "plan", operation: op, own });
  if (target && typeof target === "object" && "login" in target)
    throw new ServiceError("preview_login");
  const data = plan.safeParse(target);
  if (!data.success) throw new ServiceError("preview_expired");
  check();
  await approve(data.data);
  check();
  if (!own && (await isolatedRead(wc, { kind: "private" })) !== false)
    throw new ServiceError("preview_login");
  check();
  const result = await isolatedRead(wc, { kind: "perform", operation: op, own }, data.data.file);
  check();
  if (!result) throw new ServiceError("preview_expired");
  return untrusted(result);
}
