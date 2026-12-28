import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { memoryVault } from "../../setup/src/secrets.ts";
import { authorization } from "../src/login.ts";
import { lookup, plans, storage } from "../src/store.ts";
import { fixture, http } from "./util.ts";

async function setup(t: TestContext) {
  const { dir, draft, machine } = await fixture(t);
  const db = await storage(machine, memoryVault());
  const auth = authorization(db, () => {});
  t.after(async () => {
    await auth.close();
    await db.close();
  });
  const requests: URLSearchParams[] = [];
  const slow = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let scenario = "ok";
  const issuer = await http(t, async (req, res) => {
    assert.equal(req.url, "/token");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const params = new URLSearchParams(raw);
    requests.push(params);
    const refresh = params.get("grant_type") === "refresh_token";
    if (refresh) {
      started.resolve();
      if (scenario === "slow") await slow.promise;
      if (scenario === "denied") {
        res.writeHead(400).end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      if (scenario === "offline") {
        res.writeHead(503).end("{}");
        return;
      }
    }
    res.end(
      JSON.stringify({
        token_type: "Bearer",
        access_token: refresh ? "fake-later" : "fake-first",
        refresh_token: "fake-renew",
        expires_in: refresh ? 3600 : 1,
      }),
    );
  });
  const crud = plans(db, auth.forServer, auth.cancel);
  const { planId } = await crud.preview({
    draft: {
      ...draft,
      fields: [],
      target: {
        kind: "url",
        url: `${issuer}/mcp`,
        oauth: {
          clientId: "example",
          issuer,
          authorize: `${issuer}/login`,
          token: `${issuer}/token`,
        },
      },
    },
  });
  const key = await crud.save({ planId, values: [] });
  const row = () => lookup(db.present(), key);
  const { browser } = await auth.login(key);
  const params = new URL(browser ?? "").searchParams;
  const redirect = new URL(params.get("redirect_uri") ?? "");
  redirect.search = new URLSearchParams({
    state: params.get("state") ?? "",
    code: "fake-code",
    iss: issuer,
  }).toString();
  async function complete() {
    const done = Promise.withResolvers<void>();
    const off = db.subscribe(() => {
      if (auth.state(row()) === "signedIn") done.resolve();
    });
    const response = await fetch(redirect);
    assert.equal(response.status, 200);
    await response.text();
    await done.promise;
    off();
    assert.equal(
      createHash("sha256")
        .update(requests[0]?.get("code_verifier") ?? "")
        .digest("base64url"),
      params.get("code_challenge"),
    );
    return auth.forServer(row());
  }
  return {
    dir,
    requests,
    redirect,
    auth,
    key,
    row,
    complete,
    slow,
    started,
    mode: (name: string) => {
      scenario = name;
    },
  };
}
test("回调验证来源、一次性参数和签发方，刷新合并，拒绝已用回调和已撤销令牌", async (t) => {
  const ctx = await setup(t);
  for (const name of ["state", "iss", "code", "origin"]) {
    const url = new URL(ctx.redirect);
    if (name === "code") url.searchParams.append("code", "another");
    else if (name !== "origin") url.searchParams.set(name, "wrong");
    const r = await fetch(url, {
      headers: name === "origin" ? { origin: "http://wrong.test" } : {},
    });
    assert.equal(r.status, 400);
    await r.text();
  }
  assert.equal(ctx.requests.length, 0);
  const c = await ctx.complete();
  await assert.rejects(fetch(ctx.redirect));
  assert.deepEqual(await Promise.all([c.token?.(), c.token?.()]), ["fake-later", "fake-later"]);
  assert.equal(ctx.requests.length, 2);
  assert.doesNotMatch(
    await readFile(join(ctx.dir, "connect.json"), "utf8"),
    /fake-(?:code|first|renew|later)/,
  );
  await c.rejected?.("fake-first");
  assert.equal(ctx.auth.state(ctx.row()), "signedIn");
  await c.rejected?.("fake-later");
  assert.equal(ctx.auth.state(ctx.row()), "revoked");
  assert.equal(ctx.row().auth, undefined);
});
test("退出先封住正在刷新的回包", async (t) => {
  const ctx = await setup(t);
  const c = await ctx.complete();
  ctx.mode("slow");
  const result = assert.rejects(async () => c.token?.());
  await ctx.started.promise;
  await ctx.auth.logout(ctx.key);
  ctx.slow.resolve();
  await result;
  assert.equal(ctx.row().auth, undefined);
});
test("断网保留授权，明确被收回才清除", async (t) => {
  const ctx = await setup(t);
  const c = await ctx.complete();
  ctx.mode("offline");
  await assert.rejects(async () => c.token?.());
  assert.ok(ctx.row().auth);
  ctx.mode("denied");
  await assert.rejects(async () => c.token?.());
  assert.equal(ctx.auth.state(ctx.row()), "revoked");
});
