import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { OutsideGrant } from "@olivercode/contracts";
import type { Authorization, Consent, OutsideNetwork } from "../src/outside-network.ts";

function fake(): OutsideNetwork {
  const registry = new Map([["editor", "https://example.invalid/return"]]);
  const codes = new Map<string, Authorization & { grant: Consent }>();
  const active = new Map<string, Consent>();
  const check = (token: string) => {
    const g = active.get(token);
    if (!g || g.expiresAt <= Date.now()) throw new Error("revoked");
    return g;
  };
  return {
    async authorize(input, decision) {
      if (
        registry.get(input.client) !== input.redirect ||
        decision.revokedAt !== undefined ||
        decision.expiresAt > Date.now() + 30 * 86400000
      )
        throw new Error("denied");
      const code = randomUUID();
      codes.set(code, { ...input, grant: OutsideGrant.parse(decision) });
      return code;
    },
    async exchange(input) {
      const found = codes.get(input.code);
      if (
        !found ||
        input.client !== found.client ||
        input.redirect !== found.redirect ||
        createHash("sha256").update(input.verifier).digest("base64url") !== found.challenge
      )
        throw new Error("invalid");
      codes.delete(input.code);
      const token = randomUUID();
      active.set(token, found.grant);
      return token;
    },
    async revoke(token) {
      active.delete(token);
    },
    async subscribe(token, callback, until) {
      const grant = check(token);
      if (
        callback !== registry.get("editor") ||
        until > Math.min(Date.now() + 3600000, grant.expiresAt)
      )
        throw new Error("denied");
    },
    async *stream(token, after) {
      for (let seq = after + 1; seq <= 1200; seq++) {
        check(token);
        yield { seq, taskId: "t", state: "running" };
      }
    },
  };
}
test("公网待开放 · 本机假服务绑定应用、回调、单次授权码、租约和撤销", async () => {
  const server = fake();
  const verifier = randomUUID() + randomUUID();
  const app = { client: "editor", redirect: "https://example.invalid/return" };
  const input = { ...app, challenge: createHash("sha256").update(verifier).digest("base64url") };
  const decision = {
    grantId: "g",
    userId: "local",
    projects: ["p"],
    ceiling: "read",
    expiresAt: Date.now() + 86400000,
  } as const;
  const grant = OutsideGrant.parse(decision);
  await assert.rejects(server.authorize({ ...input, redirect: "https://other.invalid" }, grant));
  const code = await server.authorize(input, grant);
  const exchange = { ...app, code, verifier };
  for (const change of [
    { client: "other" },
    { redirect: "https://other.invalid" },
    { verifier: "wrong" },
  ])
    await assert.rejects(server.exchange({ ...exchange, ...change }));
  const token = await server.exchange(exchange);
  await assert.rejects(server.exchange(exchange));
  await assert.rejects(server.subscribe(token, "http://example.invalid/", Date.now() + 5000));
  await server.subscribe(token, app.redirect, Date.now() + 5000);
  const cursor = server.stream(token, 1100)[Symbol.asyncIterator]();
  assert.equal((await cursor.next()).value.seq, 1101);
  await server.revoke(token);
  await assert.rejects(cursor.next());
  await assert.rejects(server.subscribe(token, app.redirect, Date.now() + 5000));
});
