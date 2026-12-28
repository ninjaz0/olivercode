import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  credential,
  type ForgeApi,
  ForgeRepo,
  type ForgeScope,
  type Handlers,
  ServiceError,
} from "@olivercode/contracts";
import type { z } from "zod";

export type Input<K extends keyof typeof ForgeApi.methods> = Parameters<
  Handlers<typeof ForgeApi>[K]
>[0];
export type Event = z.output<typeof ForgeApi.events>;
export function fail(code = "invalid_request"): never {
  throw new ServiceError(code);
}
export const codeOf = (e: unknown) => (e instanceof ServiceError ? e.code : "offline");
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const repoKey = ({ host, owner, name, site }: ForgeRepo) =>
  site ? JSON.stringify([site, owner, name]) : [host, owner, name].join("/").toLowerCase();
export const key = ({ repo, account }: ForgeScope, ...ids: unknown[]) =>
  JSON.stringify([repoKey(repo), account.toLowerCase(), ...ids]);
export const match = (a: ForgeRepo | null | undefined, b: ForgeRepo) =>
  !!a && repoKey(a) === repoKey(b);
export function addressRepo(address: string) {
  const parts =
    /^(?:https:\/\/([a-z0-9.-]+)(?::443)?\/|ssh:\/\/git@([a-z0-9.-]+)(?::22)?\/|git@([a-z0-9.-]+):)([\w-]+)\/([\w.-]+?)\/?$/i.exec(
      address,
    );
  if (!parts) return;
  return ForgeRepo.safeParse({
    host: (parts[1] ?? parts[2] ?? parts[3])?.toLowerCase(),
    owner: parts[4],
    name: parts[5]?.replace(/\.git$/i, ""),
  }).data;
}
export function identify(address: string, hosts: readonly string[]) {
  const repo = addressRepo(address);
  return repo && hosts.includes(repo.host) ? repo : undefined;
}
const invisible = (raw: string) => raw.replace(/(?![\r\n\t])[\p{Bidi_Control}\p{Cc}]/gu, "�");
// Logs and text sent to an AI. Hides anything that merely looks like a secret.
export function redact(raw: string) {
  return raw
    .replace(/\p{Cc}\[[0-?]*[ -/]*[@-~]/gu, (s) => (s.charCodeAt(0) === 27 ? "" : s))
    .replace(/(?:github_pat_|gh[pousr]_|\bsk-(?:proj-)?|AKIA)[\w.-]+/gi, "[已隐藏]")
    .replace(/(?:authorization|cookie|set-cookie)\s*[:=]\s*[^\r\n]+/gi, "[已隐藏]")
    .replace(
      /(?:bearer|basic)\s+[^\s,"]+|(?:password|authorization|secret|token|api[_-]?key|cookie)["']?\s*[:=]\s*["']?[^\s"']+/gi,
      "[已隐藏]",
    )
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1")
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[已隐藏]",
    )
    .replace(/(?![\r\n\t])[\p{Bidi_Control}\p{Cc}]/gu, "�");
}
export const masked = (raw: string) =>
  invisible(raw.replace(new RegExp(credential, "g"), "[已隐藏]"));
export function verifyText(data: unknown) {
  if (typeof data === "string" && credential.test(data)) fail("sensitive");
  if (data && typeof data === "object") for (const value of Object.values(data)) verifyText(value);
}
export function json(text: string): unknown {
  try {
    return JSON.parse(text, (k, v: unknown) =>
      /^(?:token|authorization|password|access_token|secret|cookie|__proto__)$/i.test(k)
        ? undefined
        : typeof v === "string" && k !== "body" && k !== "title"
          ? invisible(v)
          : v,
    );
  } catch {
    fail("invalid_response");
  }
}
export function sensitive(path: string) {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|id_(?:rsa|ed25519|dsa|ecdsa).*|[^/]*(?:secret|credential|password|passwd|private[-_]?key|api[-_]?key|token)[^/]*|[^/]+\.(?:pem|key|pfx|p12|jks|kdbx))(?:\/|$)/i.test(
    path,
  );
}

export class Records {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS items (kind TEXT, k TEXT, value TEXT, PRIMARY KEY(kind,k))",
    );
  }
  put(kind: string, k: string, value: unknown) {
    verifyText(k);
    if (value === null) this.db.prepare("DELETE FROM items WHERE kind=? AND k=?").run(kind, k);
    else {
      verifyText(value);
      this.db
        .prepare("INSERT OR REPLACE INTO items(kind,k,value) VALUES(?,?,?)")
        .run(kind, k, JSON.stringify(value));
    }
  }
  get<T>(kind: string, k: string, schema: z.ZodType<T>): T | undefined {
    const row = this.db.prepare("SELECT value FROM items WHERE kind=? AND k=?").get(kind, k);
    return row ? schema.parse(json(String(row.value))) : undefined;
  }
  all<T>(kind: string, schema: z.ZodType<T>) {
    return this.db
      .prepare("SELECT value FROM items WHERE kind=?")
      .all(kind)
      .map((row) => schema.parse(json(String(row.value))));
  }
  close() {
    this.db.close();
  }
}
export class Plans<T> {
  private readonly items = new Map<string, { value: T; version: string; expiresAt: number }>();
  add(value: T, version: string) {
    const planId = randomUUID(),
      expiresAt = Date.now() + 300_000;
    for (const [k, v] of this.items)
      if (v.expiresAt < Date.now() || this.items.size >= 48) this.items.delete(k);
    this.items.set(planId, { value, version, expiresAt });
    return { planId, version, expiresAt };
  }
  take({ planId, version }: { planId: string; version: string }) {
    const saved = this.items.get(planId);
    this.items.delete(planId);
    if (!saved || saved.version !== version || saved.expiresAt < Date.now()) fail("stale_plan");
    return saved.value;
  }
}
