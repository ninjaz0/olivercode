// Household HTTP only. The QR pins the host's signing key. As with any HTTP
// application, this requires an honest initial download of the client code.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import type { RemoteTransport, RemoteWire } from "./remote.ts";

const token = z.string().regex(/^[\w-]{43}$/);
const opening = z.strictObject({ type: z.literal("open"), ephemeral: token });
const ready = z.strictObject({
  type: z.literal("ready"),
  session: token,
  identity: token,
  ephemeral: token,
  signature: z.string().regex(/^[\w-]{86}$/),
});
const sealed = z.strictObject({
  type: z.literal("sealed"),
  session: token,
  nonce: z.string().regex(/^[\w-]{32}$/),
  data: z.string().min(22),
});
export const HomeFrame = z.discriminatedUnion("type", [opening, sealed]);
export type HomeFrame = z.infer<typeof HomeFrame>;
type Open = z.infer<typeof opening>;
type Ready = z.infer<typeof ready>;
type Packet = z.infer<typeof sealed>;
export type HomeReply = Ready | Packet | { type: "expired" | "invalid" };
export type HomeKeys = { fingerprint: string; secretKey: Uint8Array };

export function remoteUUID(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = randomBytes(16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytesToHex(bytes);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
export function parseRemoteInvite(hash: string) {
  const match = /^#?pair=([\da-f-]{36})\.([\w-]{43})(?:\.([\w-]{43}))?$/.exec(hash);
  if (!match?.[1] || !match[2] || !z.uuid().safeParse(match[1]).success) return;
  return { hostId: match[1], code: match[2], fingerprint: match[3] };
}

function encode(bytes: Uint8Array) {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 16384)
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  return btoa(parts.join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function decode(s: string) {
  const raw = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  if (encode(bytes) !== s) throw new Error("invalid_encoding");
  return bytes;
}
export function homeSecret() {
  return ed25519.utils.randomSecretKey();
}
export function homeFingerprint(secret: Uint8Array) {
  return encode(sha256(ed25519.getPublicKey(secret)));
}
export function homeSignature(secret: Uint8Array, proof: Uint8Array) {
  return {
    publicKey: `ed25519:${encode(ed25519.getPublicKey(secret))}`,
    signature: encode(ed25519.sign(proof, secret)),
  };
}
export function verifyHomeProof(publicKey: string, signature: string, proof: Uint8Array) {
  return (
    publicKey.startsWith("ed25519:") &&
    ed25519.verify(decode(signature), proof, decode(publicKey.slice(8)), { zip215: false })
  );
}

// A fresh ephemeral key on each side. The host signs both contributions,
// its persistent identity, the host UUID and a fresh session ID as one transcript.
function transcript(hostId: string, start: Open, reply: Omit<Ready, "signature">) {
  return utf8ToBytes(
    JSON.stringify([
      "OliverCode/home/1",
      hostId,
      start.ephemeral,
      reply.identity,
      reply.ephemeral,
      reply.session,
    ]),
  );
}
function channel(session: string, shared: Uint8Array, transcript: Uint8Array) {
  const salt = sha256(transcript);
  const keys = {
    request: hkdf(sha256, shared, salt, utf8ToBytes("OliverCode/home/1/request"), 32),
    response: hkdf(sha256, shared, salt, utf8ToBytes("OliverCode/home/1/response"), 32),
  };
  shared.fill(0);
  // One random 192-bit nonce per request. Different keys in each direction,
  // same nonce binds the response to this particular in-flight request.
  const aad = utf8ToBytes(session);
  return {
    session,
    seal(side: keyof typeof keys, data: unknown, nonce = encode(randomBytes(24))): Packet {
      const box = xchacha20poly1305(keys[side], decode(nonce), aad);
      return {
        type: "sealed",
        session,
        nonce,
        data: encode(box.encrypt(utf8ToBytes(JSON.stringify(data)))),
      };
    },
    read(side: keyof typeof keys, packet: Packet) {
      if (packet.session !== session) throw new Error("invalid_session");
      return xchacha20poly1305(keys[side], decode(packet.nonce), aad).decrypt(decode(packet.data));
    },
  };
}
export function acceptHome(start: Open, hostId: string, identityKey: Uint8Array) {
  const local = x25519.keygen();
  const body = {
    type: "ready" as const,
    identity: encode(ed25519.getPublicKey(identityKey)),
    session: encode(randomBytes(32)),
    ephemeral: encode(local.publicKey),
  };
  const proof = transcript(hostId, start, body);
  const shared = x25519.getSharedSecret(local.secretKey, decode(start.ephemeral));
  local.secretKey.fill(0);
  return {
    reply: { ...body, signature: encode(ed25519.sign(proof, identityKey)) },
    channel: channel(body.session, shared, proof),
  };
}
async function connect(send: RemoteTransport, hostId: string, pin: string) {
  const local = x25519.keygen();
  const start: Open = { type: "open", ephemeral: encode(local.publicKey) };
  try {
    const raw = await send(start);
    const response = ready.safeParse(raw);
    if (!response.success) return;
    const reply = response.data;
    const identity = decode(reply.identity);
    if (encode(sha256(identity)) !== pin) return;
    const proof = transcript(hostId, start, reply);
    if (!ed25519.verify(decode(reply.signature), proof, identity, { zip215: false })) return;
    const shared = x25519.getSharedSecret(local.secretKey, decode(reply.ephemeral));
    return {
      box: channel(reply.session, shared, proof),
      expiresAt: Date.now() + 4 * 60000,
      sent: 0,
    };
  } finally {
    local.secretKey.fill(0);
  }
}

export function homeTransport(send: RemoteTransport, hostId: string, pin: string) {
  let active: ReturnType<typeof connect> | undefined;
  return async (message: RemoteWire): Promise<unknown> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      active ??= connect(send, hostId, pin);
      const pending = active;
      try {
        const session = await pending;
        if (!session) {
          if (active === pending) active = undefined;
          return { type: "error", code: "wrong_host" };
        }
        if (session.expiresAt <= Date.now() || session.sent >= 500) {
          if (active === pending) active = undefined;
          continue;
        }
        session.sent++;
        const packet = session.box.seal("request", message);
        const raw = await send(packet);
        // Only a handshake may be repeated. An interrupted write must be
        // resolved by its receipt even if an intermediary claims expiry.
        if (
          message.type === "hello" &&
          raw &&
          typeof raw === "object" &&
          "type" in raw &&
          raw.type === "expired"
        ) {
          if (active === pending) active = undefined;
          continue;
        }
        const result = sealed.safeParse(raw);
        if (!result.success || result.data.nonce !== packet.nonce)
          throw new Error("unverified_reply");
        const clear = session.box.read("response", result.data);
        return JSON.parse(new TextDecoder().decode(clear));
      } catch {
        if (active === pending) active = undefined;
        throw new Error("home_connection_lost");
      }
    }
    throw new Error("home_connection_lost");
  };
}
