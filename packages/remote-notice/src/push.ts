import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";
import type { RemoteSubscription } from "@olivercode/contracts";

export function newKey() {
  return JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
}
export function publicKey(key: string) {
  const { x, y } = JSON.parse(key);
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]).toString("base64url");
}

export function destination(sub: RemoteSubscription) {
  const u = new URL(sub.endpoint);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    u.hash ||
    !(
      (u.hostname === "fcm.googleapis.com" && /^\/(?:fcm\/send|wp)\/[\w:=-]+$/.test(u.pathname)) ||
      (u.hostname === "updates.push.services.mozilla.com" &&
        /^\/wpush\/v[12]\/[\w:=-]+$/.test(u.pathname)) ||
      (u.hostname === "web.push.apple.com" && u.pathname.length > 1) ||
      // Edge
      (/^wns2-[\w-]+\.notify\.windows\.com$/.test(u.hostname) && u.pathname.startsWith("/w/"))
    ) ||
    Buffer.from(sub.auth, "base64url").length !== 16 ||
    Buffer.from(sub.p256dh, "base64url").length !== 65
  )
    throw new Error("invalid_subscription");
  return u;
}

// One encrypted record per notification (RFC 8291, RFC 8188), VAPID per origin (RFC 8292).
export function pushPacket(key: string, sub: RemoteSubscription, message: string) {
  const url = destination(sub);
  const recipient = Buffer.from(sub.p256dh, "base64url");
  const sender = createECDH("prime256v1");
  const ephemeral = sender.generateKeys();
  const shared = sender.computeSecret(recipient);
  const salt = randomBytes(16);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), recipient, ephemeral]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, Buffer.from(sub.auth, "base64url"), info, 32));
  const derive = (label: string, length: number) =>
    Buffer.from(hkdfSync("sha256", ikm, salt, `Content-Encoding: ${label}\0`, length));
  const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  const record = Buffer.concat([
    salt,
    Buffer.from([0, 0, 16, 0, 65]),
    ephemeral,
    cipher.update(Buffer.from(`${message}\x02`)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ typ: "JWT", alg: "ES256" });
  const claims = encode({
    aud: url.origin,
    exp: Math.floor(Date.now() / 1000) + 3600,
    // Push services may write to this contact about a misbehaving sender.
    sub: "https://github.com/ninjaz0/olivercode",
  });
  const token = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(token), {
    key: createPrivateKey({ key: JSON.parse(key), format: "jwk" }),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return {
    url,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: "900",
      Authorization: `vapid t=${token}.${signature}, k=${publicKey(key)}`,
    },
    body: record,
  };
}
