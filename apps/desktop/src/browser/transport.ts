import { BrowserReply, BrowserRequest, ServiceError } from "@olivercode/contracts";
import { z } from "zod";

// Private worker messages. No preload channel for a tool request or result.
export const WebCall = z.strictObject({
  type: z.literal("webCall"),
  id: z.uuid(),
  request: BrowserRequest,
});
export const WebStop = z.strictObject({
  type: z.literal("webStop"),
  taskId: z.string(),
  turnId: z.string(),
});
export const WebResult = z.strictObject({
  type: z.literal("webResult"),
  id: z.uuid(),
  reply: BrowserReply.optional(),
});
export interface BrowserBridge {
  call(request: BrowserRequest, signal: AbortSignal): Promise<BrowserReply>;
  revoke(taskId: string, turnId: string): void;
}
export function webClient(
  send: (message: z.infer<typeof WebCall> | z.infer<typeof WebStop>) => void,
  closing: AbortSignal,
) {
  const pending = new Map<string, (result?: BrowserReply) => void>();
  function revoke(taskId: string, turnId: string) {
    send({ type: "webStop", taskId, turnId });
  }
  async function call(request: BrowserRequest, signal: AbortSignal) {
    const stop = AbortSignal.any([signal, closing, AbortSignal.timeout(660_000)]);
    stop.throwIfAborted();
    if (pending.size >= 8) throw new ServiceError("busy");
    const id = crypto.randomUUID();
    return new Promise<BrowserReply>((resolve, reject) => {
      function cancel() {
        revoke(request.taskId, request.turnId);
        complete();
      }
      function complete(result?: BrowserReply) {
        pending.delete(id);
        stop.removeEventListener("abort", cancel);
        if (!result || stop.aborted) reject(new ServiceError("access_denied"));
        else resolve(result);
      }
      stop.addEventListener("abort", cancel, { once: true });
      pending.set(id, complete);
      send({ type: "webCall", id, request });
    });
  }
  return {
    bridge: { call, revoke },
    receive: ({ id, reply }: z.infer<typeof WebResult>) => pending.get(id)?.(reply),
  };
}
