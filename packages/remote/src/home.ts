import { acceptHome, HomeFrame, type HomeReply, type RemoteReply } from "@olivercode/contracts";
import { maxBytes } from "./devices.ts";

type Dispatch = (input: unknown, controller: AbortController) => Promise<RemoteReply>;
interface Session {
  channel: ReturnType<typeof acceptHome>["channel"];
  start: string;
  expires: number;
  used: Set<string>;
}
export interface HomeIdentity {
  hostId: string;
  secret: Uint8Array;
}

// State belongs to one listener. A restart or route change invalidates all sessions.
// No device operation (including hello) is dispatched before authenticated decryption.
export function encryptedHost(identity: HomeIdentity, dispatch: Dispatch, now = Date.now) {
  const sessions = new Map<string, Session>();
  return async (input: unknown, controller: AbortController): Promise<HomeReply> => {
    const invalid = { type: "invalid" } as const;
    const frame = HomeFrame.safeParse(input);
    if (!frame.success) return invalid;
    const wire = frame.data;
    const time = now();
    try {
      if (wire.type === "open") {
        for (const [id, s] of sessions) {
          if (s.expires <= time) sessions.delete(id);
          else if (s.start === wire.ephemeral) return invalid;
        }
        if (sessions.size >= 128) return invalid;
        const { reply, channel } = acceptHome(wire, identity.hostId, identity.secret);
        sessions.set(reply.session, {
          channel,
          start: wire.ephemeral,
          expires: time + 300000,
          used: new Set(),
        });
        return reply;
      }
      const s = sessions.get(wire.session);
      if (!s || s.expires <= time || s.used.size >= 512) {
        sessions.delete(wire.session);
        return { type: "expired" };
      }
      if (s.used.has(wire.nonce)) return invalid;
      const bytes = s.channel.read("request", wire);
      // Reserve before the first await. Out-of-order concurrent reads are allowed.
      s.used.add(wire.nonce);
      const result =
        bytes.length > maxBytes
          ? { type: "error", code: "too_large" }
          : await dispatch(JSON.parse(new TextDecoder().decode(bytes)), controller);
      controller.signal.throwIfAborted();
      return s.channel.seal("response", result, wire.nonce);
    } catch {
      return invalid;
    }
  };
}
