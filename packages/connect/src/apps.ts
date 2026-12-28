import { randomUUID } from "node:crypto";
import type { ToolDocument, WidgetData } from "@olivercode/contracts";
import { z } from "zod";
import { fail } from "./config.ts";
import type { Hooks } from "./gateway.ts";
import type { Methods } from "./store.ts";

const resource = z.object({
  contents: z.tuple([
    z.object({
      uri: z.string(),
      mimeType: z.string().regex(/^text\/html(?:;|$)/i),
      text: z
        .string()
        .min(1)
        .max(512 * 1024),
    }),
  ]),
});
export interface AppSession {
  tool: string;
  server: string;
  initial: string;
  structuredContent?: WidgetData;
  input: string;
  current(): boolean;
  call(
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean; structuredContent?: WidgetData }>;
}
export type Archive = (ref: string) => ToolDocument | undefined;
export function applications(archive?: Archive) {
  const pages = new Map<string, { page: ToolDocument; session?: AppSession }>();
  const snapshot: NonNullable<Hooks["snapshot"]> = async (
    peer,
    uri,
    signal,
    task,
    serverId,
    session,
    publish,
  ) => {
    const result = await peer.rpc("resources/read", { uri }, signal);
    const [resourcePage] = resource.parse(result).contents;
    if (resourcePage.uri !== uri || !uri.startsWith("ui://") || signal.aborted) return;
    const html = peer.clean(resourcePage.text);
    if (Buffer.byteLength(html) > 512 * 1024) return;
    const ref = randomUUID();
    const page = {
      taskId: task.taskId,
      turnId: task.turnId,
      serverId,
      html,
      tool: session?.tool ?? "",
      server: session?.server ?? "",
      initial: session?.initial ?? "",
      structuredContent: session?.structuredContent,
      input: session?.input ?? "{}",
    };
    if (!archive && pages.size >= 16) pages.delete(pages.keys().next().value ?? "");
    pages.set(ref, { page, session });
    signal.addEventListener("abort", () => pages.delete(ref), { once: true });
    publish?.(ref, page);
    return ref;
  };
  function find({ taskId, turnId, appRef }: { taskId: string; turnId: string; appRef: string }) {
    const active = pages.get(appRef);
    const page = archive ? archive(appRef) : active?.page;
    if (!page || page.taskId !== taskId || page.turnId !== turnId) return fail("connect_expired");
    const session = active?.session;
    return { page, session: session?.current() ? session : undefined };
  }
  const showApp: Methods["showApp"] = async (input) => {
    const { page, session } = find(input);
    return {
      document: page.html,
      tool: page.tool,
      server: page.server,
      initial: page.initial,
      structuredContent: page.structuredContent,
      input: page.input,
      live: !!session,
    };
  };
  const appAction: Methods["appAction"] = async (input) => {
    const { session } = find(input);
    if (!session || session.tool !== input.tool) return fail("connect_expired");
    return session.call(input.args);
  };
  return {
    snapshot,
    showApp,
    appAction,
    async appLive(input: Parameters<Methods["appLive"]>[0]) {
      return { live: !!find(input).session };
    },
    retire(id: string) {
      for (const [key, p] of pages) if (p.page.serverId === id) pages.delete(key);
    },
    close() {
      pages.clear();
    },
  };
}
