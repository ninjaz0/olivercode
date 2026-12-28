import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fail } from "./config.ts";
import type { Hooks } from "./gateway.ts";
import type { Methods } from "./store.ts";

const resource = z.object({
  contents: z.tuple([
    z.object({
      uri: z.string(),
      mimeType: z.string().regex(/^text\/html(?:;|$)/i),
      text: z.string().min(1).max(120000),
    }),
  ]),
});
// The viewer is a native, script-free partition. No page messages or tool callbacks.
// Never include an untrusted document in a transcript, event, or the model's result.
export function applications() {
  const pages = new Map<
    string,
    { serverId: string; taskId: string; turnId: string; html: string }
  >();
  const snapshot: NonNullable<Hooks["snapshot"]> = async (peer, uri, signal, task, serverId) => {
    const result = await peer.rpc("resources/read", { uri }, signal);
    const [page] = resource.parse(result).contents;
    if (page.uri !== uri || !uri.startsWith("ui://") || signal.aborted) return;
    const html = peer.clean(page.text);
    if (Buffer.byteLength(html) > 120000) return;
    const ref = randomUUID();
    if (pages.size >= 16) pages.delete(pages.keys().next().value ?? "");
    pages.set(ref, { taskId: task.taskId, turnId: task.turnId, serverId, html });
    return ref;
  };
  const showApp: Methods["showApp"] = async ({ taskId, turnId, appRef }) => {
    const page = pages.get(appRef);
    if (page?.taskId !== taskId || page.turnId !== turnId) fail("connect_expired");
    return { document: page.html };
  };
  return {
    snapshot,
    showApp,
    retire(id: string) {
      for (const [key, p] of pages) if (p.serverId === id) pages.delete(key);
    },
    close() {
      pages.clear();
    },
  };
}
