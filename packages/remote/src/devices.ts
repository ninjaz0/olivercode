import {
  createHash,
  createPublicKey,
  randomBytes,
  randomInt,
  randomUUID,
  verify,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  homeFingerprint,
  homeSecret,
  limitPermission,
  PAIR_LIFETIME,
  type PairRequest,
  REMOTE_PROTOCOL,
  type RemoteApi,
  type RemoteCall,
  type RemoteError,
  RemoteGrant,
  RemoteStatus,
  type RemoteWire,
  remoteProof,
  ServiceError,
  verifyHomeProof,
} from "@olivercode/contracts";

export const maxBytes = 1024 * 1024;
const token = () => randomBytes(32).toString("base64url");
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export class Refusal extends Error {
  readonly code: RemoteError;
  constructor(code: RemoteError) {
    super(code);
    this.code = code;
  }
}
export function deny(code: RemoteError): never {
  throw new Refusal(code);
}
type Input<K extends keyof typeof RemoteApi.methods> = ReturnType<
  (typeof RemoteApi.methods)[K]["input"]["parse"]
>;
const identity = RemoteStatus.pick({ hostId: true, name: true, icon: true });
type Profile = ReturnType<typeof identity.parse>;
const inactivity = 30 * 24 * 60 * 60_000;

export class Devices {
  readonly db: DatabaseSync;
  profile: Profile;
  private readonly changed: () => void;
  private readonly now: () => number;
  private readonly challenges = new Map<string, { expires: number; features: string[] }>();
  private invite?: {
    hash: string;
    expiresAt: number;
    claim?: { key: string; request: PairRequest };
  };
  private refused?: { key: string; reason: "denied" | "pair_expired" };
  private readonly transfers = new Map<string, Set<AbortController>>();

  constructor(file: string, changed: () => void, now = Date.now) {
    this.changed = changed;
    this.now = now;
    const db = new DatabaseSync(file);
    this.db = db;
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS home_identity (id INTEGER PRIMARY KEY, secret BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS home_networks (id TEXT PRIMARY KEY, profile TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, task TEXT NOT NULL, permission TEXT NOT NULL, digest TEXT NOT NULL, failed TEXT);`);
    const existing = db.prepare("SELECT body FROM profile WHERE id=1").get();
    this.profile = existing
      ? identity.parse(JSON.parse(String(existing.body)))
      : { hostId: randomUUID(), name: "这台电脑", icon: "desktop" };
    if (!existing) this.rename(this.profile);
  }
  homeIdentity() {
    const row = this.db.prepare("SELECT secret FROM home_identity WHERE id=1").get();
    if (row?.secret instanceof Uint8Array) return row.secret;
    const secret = homeSecret();
    this.db.prepare("INSERT INTO home_identity VALUES(1,?)").run(secret);
    return secret;
  }
  trustedNetwork(id: string, profile: string) {
    return (
      this.db.prepare("SELECT profile FROM home_networks WHERE id=?").get(id)?.profile === profile
    );
  }
  trustNetwork(id: string, profile: string) {
    this.db.prepare("INSERT OR REPLACE INTO home_networks VALUES (?,?)").run(id, profile);
  }
  rename(input: Input<"rename">) {
    const profile = identity.parse({ ...input, hostId: this.profile.hostId });
    this.db.prepare("INSERT OR REPLACE INTO profile VALUES (1,?)").run(JSON.stringify(profile));
    this.profile = profile;
  }
  list() {
    const devices = this.db
      .prepare("SELECT body FROM devices")
      .all()
      .map((row) => RemoteGrant.parse(JSON.parse(String(row.body))));
    return devices.filter((d) => {
      if (this.now() - d.lastUsed < inactivity) return true;
      this.revoke(d.deviceId);
      return false;
    });
  }
  private by(key: string) {
    const row = this.db.prepare("SELECT body FROM devices WHERE fingerprint=?").get(key);
    if (!row) return;
    const grant = RemoteGrant.parse(JSON.parse(String(row.body)));
    if (this.now() - grant.lastUsed < inactivity) return grant;
    this.revoke(grant.deviceId);
  }
  issue(origin: string, home = false) {
    this.pending();
    this.cancel();
    const code = token();
    const expiresAt = this.now() + PAIR_LIFETIME;
    this.invite = { hash: digest(code), expiresAt };
    const pin = home ? `.${homeFingerprint(this.homeIdentity())}` : "";
    return { url: `${origin}/#pair=${this.profile.hostId}.${code}${pin}`, expiresAt };
  }
  cancel() {
    if (this.invite?.claim) this.refused = { key: this.invite.claim.key, reason: "denied" };
    this.invite = undefined;
    this.changed();
  }
  pending() {
    if (this.invite && this.now() >= this.invite.expiresAt) {
      if (this.invite.claim) this.refused = { key: this.invite.claim.key, reason: "pair_expired" };
      this.invite = undefined;
    }
    return this.invite?.claim?.request;
  }
  pair(key: string, { name, code, kind }: Extract<RemoteCall, { type: "pair" }>) {
    this.pending();
    const invite = this.invite;
    if (!invite || digest(code) !== invite.hash) deny("pair_expired");
    if (invite.claim || this.by(key)) deny("pair_used");
    const request = {
      name,
      kind,
      requestId: randomUUID(),
      digits: String(randomInt(10000)).padStart(4, "0"),
      expiresAt: invite.expiresAt,
    };
    invite.claim = { key, request };
    this.refused = undefined;
    this.changed();
    return request;
  }
  decide(input: Input<"decide">) {
    const request = this.pending();
    const key = this.invite?.claim?.key;
    if (!request || !key || request.requestId !== input.requestId)
      throw new ServiceError("pair_expired");
    if (!input.allow) return this.cancel();
    const device = RemoteGrant.parse({
      deviceId: randomUUID(),
      name: request.name,
      kind: request.kind,
      permissions: input.permissions,
      screens: request.kind === "computer" ? input.screens : undefined,
      ceiling: input.ceiling,
      taskIds: input.taskIds,
      revision: 1,
      pairedAt: this.now(),
      lastUsed: this.now(),
    });
    this.db
      .prepare("INSERT INTO devices VALUES (?,?,?)")
      .run(device.deviceId, key, JSON.stringify(device));
    this.invite = undefined;
    this.changed();
  }
  narrow(input: Input<"narrow">) {
    const grant = this.list().find((d) => d.deviceId === input.deviceId);
    if (
      !grant ||
      grant.revision !== input.revision ||
      (input.ceiling && limitPermission(input.ceiling, grant.ceiling ?? "ask") !== input.ceiling) ||
      input.screens?.some((id) => !grant.screens?.includes(id)) ||
      input.permissions.some((p) => !grant.permissions.includes(p)) ||
      (grant.taskIds &&
        (!input.taskIds || input.taskIds.some((id) => !grant.taskIds?.includes(id))))
    )
      throw new ServiceError("stale");
    this.save({
      ...grant,
      ceiling: input.ceiling ?? grant.ceiling,
      permissions: input.permissions,
      screens: input.screens,
      taskIds: input.taskIds,
      revision: grant.revision + 1,
    });
    this.abort(grant.deviceId);
    this.changed();
  }
  private save(grant: RemoteGrant) {
    this.db
      .prepare("UPDATE devices SET body=? WHERE id=?")
      .run(JSON.stringify(grant), grant.deviceId);
  }
  access(key: string) {
    this.pending();
    if (this.invite?.claim?.key === key) deny("pending");
    if (this.refused?.key === key) deny(this.refused.reason);
    const grant = this.by(key);
    if (!grant) deny("unpaired");
    if (this.now() - grant.lastUsed >= 1000) {
      grant.lastUsed = this.now();
      this.save(grant);
    }
    return grant;
  }
  // The HTTP layer releases this lease on response close, including while bytes are draining.
  track(id: string, controller: AbortController) {
    controller.signal.throwIfAborted();
    const active = this.transfers.get(id) ?? new Set();
    if (active.size >= 12) deny("slow_down");
    active.add(controller);
    this.transfers.set(id, active);
    controller.signal.addEventListener(
      "abort",
      () => {
        active.delete(controller);
        if (!active.size) this.transfers.delete(id);
      },
      { once: true },
    );
  }
  private abort(id: string) {
    for (const transfer of this.transfers.get(id) ?? []) transfer.abort();
  }
  revoke(id: string) {
    this.db.prepare("DELETE FROM devices WHERE id=?").run(id);
    this.abort(id);
    this.changed();
  }
  clear() {
    for (const id of this.transfers.keys()) this.abort(id);
    this.challenges.clear();
    this.cancel();
  }
  challenge(features: string[]) {
    const now = this.now();
    for (const [key, item] of this.challenges) {
      if (item.expires > now) break;
      this.challenges.delete(key);
    }
    if (this.challenges.size >= 1024) deny("slow_down");
    const challenge = token();
    this.challenges.set(challenge, { expires: now + 60_000, features });
    return {
      type: "welcome" as const,
      ...this.profile,
      protocol: REMOTE_PROTOCOL,
      features,
      challenge,
      now,
      maxBytes,
    };
  }
  authenticate(message: Extract<RemoteWire, { type: "call" }>) {
    const { hostId, challenge, publicKey, signature, payload } = message;
    if (hostId !== this.profile.hostId) deny("wrong_host");
    const ticket = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    if (!ticket || ticket.expires <= this.now()) deny("challenge_expired");
    try {
      if (publicKey.startsWith("ed25519:")) {
        if (!verifyHomeProof(publicKey, signature, remoteProof(hostId, challenge, payload)))
          deny("invalid_proof");
        return { fingerprint: digest(publicKey), features: ticket.features };
      }
      const der = Buffer.from(publicKey, "base64");
      const key = createPublicKey({ key: der, format: "der", type: "spki" });
      if (
        key.asymmetricKeyType === "ec" &&
        key.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
        key.export({ format: "der", type: "spki" }).equals(der) &&
        verify(
          "sha256",
          remoteProof(hostId, challenge, payload),
          { key, dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64"),
        )
      )
        return { fingerprint: digest(der), features: ticket.features };
    } catch {}
    return deny("invalid_proof");
  }
}
