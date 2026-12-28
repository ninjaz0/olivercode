import assert from "node:assert/strict";
import test from "node:test";
import { type IssueConnection, type IssueDetail, issueId } from "@olivercode/contracts";
import { connection, detail, fixture, identity, projectDir, ref, scope } from "./fixture.ts";

test("secrets only in the vault, multiple workspaces, failure isolation and stale disconnect", async () => {
  const f = fixture();
  const first = await f.setup();
  const status = await f.api.status({});
  const other = { ...ref, account: "workspace2" };
  await f.setup(
    { ...connection, account: other.account },
    { ...detail, ref: other },
    crypto.randomUUID(),
  );
  await assert.rejects(
    f.api.disconnect({ account: identity, revision: status.revision }),
    /stale_plan/,
  );
  const list = await f.api.list({ filter: { query: "ABC-7", projectDir } });
  assert.equal(list.issues.length, 2);
  assert.equal(list.errors.length, 2);
  assert.equal(list.errors[0]?.code, "rate_limited");
  assert.notEqual(issueId(ref), issueId(other));
  await f.api.saveView({ name: "view", filter: { scope } });
  const after = await f.make().handlers.status({});
  assert.equal(after.views[0]?.name, "view");
  assert.ok(!JSON.stringify([first, list, f.changes, f.persisted, after]).includes(f.userSecret));
  assert.equal(after.connections[0]?.storage, "memory");
  const revision = after.revision;
  await f.api.disconnect({ account: identity, revision });
  await assert.rejects(
    f.api.bind({ binding: status.bindings[0] as never, revision }),
    /stale_plan/,
  );
  await assert.rejects(f.api.detail({ ref }), /disconnected/);
});

test("only default Linear team is writable; revoke permission, team choice and stale version invalidate writes", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const change = { kind: "transition", actionId: "move", ref, version } as const;
  await assert.rejects(
    f.api.plan({ projectDir, change: { ...change, ref: { ...ref, scope: "another" } } }),
    /read_only/,
  );
  await assert.rejects(
    f.api.plan({ projectDir, change: { ...change, actionId: "two" } }),
    /invalid_choice/,
  );
  const plan = await f.api.plan({ projectDir, change });
  const selected = f.conns.get(f.userSecret)?.scopes[0];
  assert.ok(selected);
  selected.writable = false;
  await assert.rejects(
    f.api.execute({ planId: plan.planId, version: plan.version }),
    /account_changed/,
  );
  selected.writable = true;
  const next = await f.api.plan({ projectDir, change });
  f.items.set(issueId(ref), { ...detail, body: "changed" });
  await assert.rejects(f.api.execute({ planId: next.planId, version: next.version }), /stale_plan/);
  assert.equal(f.writes.length, 0);
});
test("approval is immutable, duplicate clicks post once, ignored assignee is reported separately", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const review = await f.api.plan({
    projectDir,
    change: { kind: "edit", ref, version, title: "edited", assignees: ["person"] },
  });
  assert.equal(f.writes.length, 0);
  if (review.change.kind === "edit") review.change.title = "tampered";
  const grant = { planId: review.planId, version: review.version };
  const [one, two] = await Promise.all([f.api.execute(grant), f.api.execute(grant)]);
  assert.deepEqual(one, two);
  assert.equal(one.status, "partial");
  assert.deepEqual(one.missing, ["assignees"]);
  assert.equal(f.writes.length, 1);
  assert.equal((await f.api.detail({ ref })).title, "edited");
});
test("lost response is checked, pending operation survives restart with no text and no replay", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const review = await f.api.plan({
    projectDir,
    change: { kind: "comment", ref, version, body: "private draft" },
  });
  f.flags.timeout = true;
  f.flags.failRead = true;
  assert.equal(
    (await f.api.execute({ planId: review.planId, version: review.version })).status,
    "unknown",
  );
  assert.ok(!f.persisted.join("").includes("private draft"));
  await f.service.close();
  f.flags.failRead = false;
  const restart = f.make();
  assert.equal((await restart.handlers.status({})).pending.length, 1);
  assert.equal((await restart.handlers.recheck({ planId: review.planId })).status, "verified");
  assert.equal(f.writes.length, 1);
  assert.equal((await restart.handlers.status({})).pending.length, 0);
});
test("lost creation is never re-sent or attributed by title alone", async () => {
  const f = fixture();
  await f.setup();
  f.flags.timeout = true;
  const input = { projectDir, change: { kind: "create", scope, title: "new item" } } as const;
  const first = await f.api.plan(input);
  const result = await f.api.execute({ planId: first.planId, version: first.version });
  assert.equal(result.status, "unknown");
  assert.equal(result.ref?.key, "ABC-8");
  const retry = await f.api.plan(input);
  await assert.rejects(
    f.api.execute({ planId: retry.planId, version: retry.version }),
    /check_first/,
  );
  assert.equal(f.writes.length, 1);
  // Only the user, after looking at the site, can release it.
  await f.api.dismiss({ planId: first.planId });
  assert.equal((await f.api.status({})).pending.length, 0);
  const again = await f.api.plan(input);
  await f.api.execute({ planId: again.planId, version: again.version });
  assert.equal(f.writes.length, 2);
});
test("Jira audience defaults closed, ordinary issues reject internal notes, service refuses without retry", async () => {
  const f = fixture();
  const conn: IssueConnection = {
    ...connection,
    tracker: "jira",
    host: "team.invalid",
    scopes: [{ id: "ABC", name: "team", code: "ABC", writable: true }],
  };
  const ticket: IssueDetail = {
    ...detail,
    ref: { ...ref, tracker: "jira", host: conn.host, scope: "ABC" },
    kind: "service",
  };
  const { version } = await f.setup(conn, ticket);
  const change = { kind: "comment", ref: ticket.ref, body: "note", version } as const;
  const plan = await f.api.plan({ projectDir, change });
  assert.equal(plan.change.kind === "comment" && plan.change.audience, "internal");
  f.flags.deny = true;
  assert.equal(
    (await f.api.execute({ planId: plan.planId, version: plan.version })).status,
    "rejected",
  );
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0], { ...change, audience: "internal" });
  for (const kind of ["normal", "unknown"] as const) {
    f.items.set(issueId(ticket.ref), { ...ticket, kind });
    const { version } = await f.api.detail({ ref: ticket.ref });
    await assert.rejects(
      f.api.plan({ projectDir, change: { ...change, version, audience: "internal" } }),
      kind === "normal" ? /invalid_audience/ : /unknown_type/,
    );
  }
});

test("a lost comment is not verified based on an identical message from someone else", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const review = await f.api.plan({
    projectDir,
    change: { kind: "comment", ref, version, body: "same message" },
  });
  f.flags.timeout = true;
  f.flags.failRead = true;
  await f.api.execute({ planId: review.planId, version: review.version });
  f.flags.failRead = false;
  const message = f.items.get(issueId(ref))?.comments.at(-1);
  assert.ok(message);
  message.authorId = "other";
  assert.equal((await f.api.recheck({ planId: review.planId })).status, "unknown");
  assert.equal(f.writes.length, 1);
});

test("同一 Jira 账号两个站点的同编号工单、网址和回复范围彼此隔离", async () => {
  const f = fixture();
  const data = ["one.invalid", "two.invalid"].map((host) => {
    const conn: IssueConnection = {
      ...connection,
      tracker: "jira",
      host,
      scopes: [{ id: "ABC", code: "ABC", name: "A", writable: true }],
    };
    const ticket: IssueDetail = {
      ...detail,
      kind: "service",
      title: host,
      ref: { ...ref, tracker: "jira", host, scope: "ABC" },
    };
    return { conn, ticket };
  });
  for (const { conn, ticket } of data) await f.setup(conn, ticket, crypto.randomUUID());
  const list = await f.api.list({ filter: { tracker: "jira" } });
  assert.equal(list.issues.length, 2);
  for (const { ticket } of data) {
    const { ref } = ticket;
    const item = await f.api.detail({ ref });
    assert.equal(item.title, ref.host);
    const target = { tracker: ref.tracker, scope: ref.scope, host: ref.host, account: ref.account };
    const other = ref.host === "one.invalid" ? "two.invalid" : "one.invalid";
    await assert.rejects(
      f.api.resolve({ scope: target, value: `https://${other}/browse/ABC-7` }),
      /wrong_scope/,
    );
    const { version, planId } = await f.api.plan({
      projectDir,
      change: {
        kind: "comment",
        version: item.version,
        ref,
        body: "approved",
        audience: "customer",
      },
    });
    assert.equal((await f.api.execute({ planId, version })).status, "verified");
  }
  assert.deepEqual(
    f.writes.map((c) => c.kind === "comment" && [c.ref.host, c.audience]),
    [
      ["one.invalid", "customer"],
      ["two.invalid", "customer"],
    ],
  );
});

test("Linear 重排团队后仍只允许已选默认团队写入，解除绑定后仍可按网址读", async () => {
  const f = fixture();
  const conn = { ...connection, workspace: "shop" };
  const { version } = await f.setup(conn);
  const saved = f.conns.get(f.userSecret);
  assert.ok(saved);
  saved.scopes.reverse();
  await f.api.connect({ tracker: "linear", secret: f.userSecret });
  const status = await f.api.status({});
  assert.equal(status.bindings[0]?.defaultScope, scope.scope);
  const change = { kind: "transition", ref, version, actionId: "move" } as const;
  await f.api.plan({ projectDir, change });
  await assert.rejects(
    f.api.plan({
      projectDir,
      change: { ...change, ref: { ...ref, scope: "another", key: "OTHER-7" } },
    }),
    /read_only/,
  );
  await f.api.unbind({ projectDir, account: identity, revision: status.revision });
  const result = await f.api.resolve({
    scope,
    value: "https://linear.app/shop/issue/ABC-7/summary",
  });
  assert.equal((await f.api.detail({ ref: result })).title, detail.title);
  await assert.rejects(f.api.plan({ projectDir, change }), /read_only/);
  assert.equal(f.writes.length, 0);
});

test("同主机 GitHub 上游与 fork 重号，未绑定的仓库不能借用另一仓库的授权", async () => {
  const f = fixture();
  const id = { tracker: "github", host: "code.invalid", account: "viewer" } as const;
  const origins = ["upstream/shop", "fork/shop"];
  const scopes = origins.map((id) => ({ id, name: id, code: id, writable: true }));
  f.conns.set(id.account, {
    ...id,
    capabilities: connection.capabilities,
    label: "viewer",
    storage: "forge",
    scopes,
  });
  await f.api.connect({ ...id, repository: "upstream/shop" });
  await f.api.bind({
    binding: { ...id, projectDir, scopes: ["upstream/shop"], defaultScope: "upstream/shop" },
    revision: (await f.api.status({})).revision,
  });
  for (const origin of origins) {
    const ref = { ...id, scope: origin, key: "7" };
    f.items.set(issueId(ref), { ...detail, ref, title: origin });
    const issue = await f.api.detail({ ref });
    assert.equal(issue.title, origin);
    const plan = f.api.plan({
      projectDir,
      change: { kind: "comment", ref, body: "reply", version: issue.version },
    });
    if (origin === "fork/shop") await assert.rejects(plan, /read_only/);
    else await plan;
  }
  assert.equal((await f.api.list({ filter: { projectDir } })).issues.length, 1);
  assert.equal((await f.api.list({ filter: {} })).issues.length, 2);
  assert.equal(f.writes.length, 0);
});

test("本机关联、保存筛选和写入中的回执不会反复刷新所有平台", async () => {
  const f = fixture();
  const { version } = await f.setup();
  const reloads: boolean[] = [];
  f.service.subscribe((event) => reloads.push(event.reload));
  f.add("existing");
  await f.api.link({ taskId: "existing", ref });
  await f.api.saveView({ name: "one", filter: {} });
  assert.equal(reloads.some(Boolean), false);
  const plan = await f.api.plan({
    projectDir,
    change: { kind: "comment", ref, version, body: "reply" },
  });
  await f.api.execute({ planId: plan.planId, version: plan.version });
  assert.equal(reloads.filter(Boolean).length, 1);
});
