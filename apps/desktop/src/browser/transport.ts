import { BrowserReply, BrowserRequest, DeviceRequest, ServiceError } from "@olivercode/contracts";
import { z } from "zod";

// Private worker messages. No preload channel for a tool request or result.
export const WebCall = z.strictObject({
  type: z.literal("webCall"),
  id: z.uuid(),
  request: z.union([BrowserRequest, DeviceRequest]),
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
export const PictureCall = z.strictObject({
  type: z.literal("pictureCall"),
  id: z.uuid(),
  request: z.union([
    z.strictObject({ taskId: z.string(), turnId: z.string() }),
    z.strictObject({ bytes: z.instanceof(Uint8Array).refine((b) => b.length <= 16 * 1024 * 1024) }),
  ]),
});
export const PictureResult = z.strictObject({
  type: z.literal("pictureResult"),
  id: z.uuid(),
  data: z.string().optional(),
});
export interface BrowserBridge {
  device?(request: DeviceRequest, signal: AbortSignal): Promise<BrowserReply>;
  picture?: (
    request: z.infer<typeof PictureCall>["request"],
    signal: AbortSignal,
  ) => Promise<string>;
  call(request: BrowserRequest, signal: AbortSignal): Promise<BrowserReply>;
  revoke(taskId: string, turnId: string): void;
}
export function webClient(
  send: (
    message: z.infer<typeof PictureCall> | z.infer<typeof WebCall> | z.infer<typeof WebStop>,
  ) => void,
  closing: AbortSignal,
) {
  const pending = new Map<string, (result?: BrowserReply) => void>();
  function revoke(taskId: string, turnId: string) {
    send({ type: "webStop", taskId, turnId });
  }
  async function call(request: BrowserRequest | DeviceRequest, signal: AbortSignal) {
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
  const pictures = new Map<string, (data?: string) => void>();
  const picture: NonNullable<BrowserBridge["picture"]> = async (request, signal) => {
    const stop = AbortSignal.any([closing, signal, AbortSignal.timeout(15000)]);
    stop.throwIfAborted();
    if (pictures.size >= 3) throw new ServiceError("busy");
    const id = crypto.randomUUID();
    return new Promise<string>((resolve, reject) => {
      function cancel() {
        finish();
      }
      function finish(data?: string) {
        pictures.delete(id);
        stop.removeEventListener("abort", cancel);
        if (data && !stop.aborted) resolve(data);
        else reject(new ServiceError("preview_hidden"));
      }
      pictures.set(id, finish);
      stop.addEventListener("abort", cancel, { once: true });
      send({ type: "pictureCall", id, request });
    });
  };
  return {
    bridge: { call, revoke, picture, device: call },
    picture: ({ id, data }: z.infer<typeof PictureResult>) => pictures.get(id)?.(data),
    receive: ({ id, reply }: z.infer<typeof WebResult>) => pending.get(id)?.(reply),
  };
}
