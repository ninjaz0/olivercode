import assert from "node:assert/strict";
import test from "node:test";
import { IssueDetail, type IssueScope } from "@olivercode/contracts";
import { fromAdf, toAdf } from "../src/adf.ts";
import { resolve } from "../src/driver.ts";
import { github } from "../src/github.ts";
import { jira } from "../src/jira.ts";
import { linear } from "../src/linear.ts";
import { authenticated } from "../src/transport.ts";

const dummy = crypto.randomUUID();
const account = {
  tracker: "jira",
  site: "https://desk.invalid",
  email: "dev@example.invalid",
  secret: dummy,
} as const;
const updated = "2026-05-01T00:00:00Z";
test("Jira rejects non-site inputs before fetch and blocks redirects and reflected secrets", async () => {
  const never = async () => {
    throw new Error("unexpected request");
  };
  for (const site of [
    "http://desk.invalid",
    "https://u:p@desk.invalid",
    "https://desk.invalid/a",
    "https://desk.invalid?x",
    "https://desk.invalid\\x",
  ]) {
    assert.throws(() => authenticated({ ...account, site }, never), /invalid_site/);
  }
  let calls = 0;
  const read = authenticated(account, async (url, init) => {
    calls++;
    assert.equal(url.origin, account.site);
    assert.equal(init.redirect, "error");
    return Response.redirect("https://elsewhere.invalid");
  });
  await assert.rejects(read("/rest/api/3/myself"), /redirect/);
  await assert.rejects(read("//elsewhere.invalid/rest/api/3/myself"), /wrong_scope/);
  assert.equal(calls, 1);
  await assert.rejects(
    jira(account, async () => Response.json({ displayName: dummy, accountId: "a" })).identify(),
    /invalid_response/,
  );
});
test("Jira normalizes actions by ID and posts one explicit internal comment even on 403", async () => {
  const writes: unknown[] = [];
  const driver = jira(account, async (url, init) => {
    assert.equal(url.origin, account.site);
    if (init.method === "POST") {
      writes.push([url.pathname, JSON.parse(String(init.body))]);
      return Response.json({ message: dummy }, { status: 403 });
    }
    if (url.pathname.endsWith("/transitions"))
      return Response.json({
        transitions: ["resolve", "cancel"].map((id) => ({
          id,
          name: id,
          to: { id: "3", name: "done" },
        })),
      });
    if (url.pathname.endsWith("/comment"))
      return Response.json({
        values: [{ id: "31", body: "note", public: false }],
        isLastPage: true,
      });
    return Response.json({
      key: "TEAM-12",
      fields: {
        project: { key: "TEAM", name: "desk", projectTypeKey: "service_desk" },
        summary: "item",
        updated,
        status: { id: "1", name: "open" },
        issuetype: { id: "2", name: "Help" },
        labels: [],
        description: null,
      },
    });
  });
  const ref = {
    tracker: "jira",
    account: "a",
    host: "desk.invalid",
    scope: "TEAM",
    key: "TEAM-12",
  } as const;
  const issue = IssueDetail.parse(await driver.detail(ref));
  assert.deepEqual(
    issue.actions.map((a) => a.id),
    ["resolve", "cancel"],
  );
  assert.equal(issue.comments[0]?.audience, "internal");
  await assert.rejects(
    driver.write({ kind: "comment", version: updated, ref, body: "private", audience: "internal" }),
    /forbidden/,
  );
  assert.deepEqual(writes, [
    ["/rest/servicedeskapi/request/TEAM-12/comment", { body: "private", public: false }],
  ]);
  await assert.rejects(
    driver.write({ kind: "transition", version: updated, ref, actionId: "cancel" }),
    /forbidden/,
  );
  assert.deepEqual(writes[1], [
    "/rest/api/3/issue/TEAM-12/transitions",
    { transition: { id: "cancel" } },
  ]);
});
test("ADF round-trips Markdown structure and flags unsupported material", () => {
  const text =
    "# 示例\n\n**关键** 和 [链接](https://example.invalid)\n\n- 一\n- 二\n\n```js\n1\n```";
  const { doc, warning } = toAdf(text);
  assert.equal(warning, false);
  assert.deepEqual(fromAdf(doc), { body: text, warning: false });
  const other = fromAdf({
    type: "doc",
    version: 1,
    content: [{ type: "extension", attrs: { name: "diagram" } }],
  });
  assert.equal(other.warning, true);
  assert.match(other.body, /diagram/);
  assert.equal(toAdf("![image](https://example.invalid)").warning, true);
  assert.equal(toAdf("<script>alert(1)</script>").warning, true);
});
test("Linear checks workspace, team and pagination. GraphQL limits remain recognizable", async () => {
  const input = { tracker: "linear", secret: dummy } as const;
  for (const status of [400, 429, 200]) {
    const driver = linear(input, async () =>
      Response.json({ errors: [{ extensions: { code: "RATELIMITED" } }] }, { status }),
    );
    await assert.rejects(driver.identify(), /rate_limited/);
  }
  const driver = linear(input, async (url, init) => {
    assert.equal(url.href, "https://api.linear.app/graphql");
    assert.equal(new Headers(init.headers).get("Authorization"), dummy);
    const { query, variables } = JSON.parse(String(init.body));
    if (query.includes("Viewer"))
      return Response.json({
        data: {
          viewer: {
            id: "a",
            name: "viewer",
            organization: { id: "A", name: "team", urlKey: "ws" },
          },
        },
      });
    const next = !variables.after;
    return Response.json({
      data: {
        teams: {
          nodes: [{ id: next ? "t1" : "t2", name: "product", key: next ? "A" : "B" }],
          pageInfo: { hasNextPage: next, endCursor: "two" },
        },
      },
    });
  });
  const conn = await driver.identify();
  assert.equal(conn.scopes.length, 2);
  const scope: IssueScope = {
    tracker: "linear",
    host: conn.host,
    account: conn.account,
    scope: "t2",
  };
  assert.equal(resolve(scope, conn, "https://linear.app/ws/issue/B-1/test").key, "B-1");
  for (const val of [
    "A-1",
    "https://linear.app/other/issue/B-1",
    "https://evil.invalid/ws/issue/B-1",
  ])
    assert.throws(() => resolve(scope, conn, val), /wrong_scope/);
});
test("GitHub uses the forge operation contract, keeps scope isolated, rejects PRs and paginates labels", async () => {
  const input = {
    tracker: "github",
    host: "code.invalid",
    account: "viewer",
    repository: "team/repo",
  } as const;
  const issue = {
    title: "item",
    number: 1,
    state: "open",
    updated_at: updated,
    labels: [{ name: "old" }],
    assignees: [],
  };
  const pr = { ...issue, number: 2, pull_request: {} };
  const writes: unknown[] = [];
  const driver = github(input, async (scope, op, signal) => {
    assert.deepEqual(scope, {
      repo: { host: input.host, owner: "team", name: "repo" },
      account: input.account,
    });
    assert.ok(signal);
    assert.ok(!("path" in op));
    if (op.method !== "GET") {
      writes.push(op);
      return { id: 42, number: 3 };
    }
    switch (op.resource) {
      case "issues":
        return [issue, pr];
      case "issue":
        return op.number === 2 ? pr : issue;
      case "labels":
        return op.page === 1
          ? Array.from({ length: 100 }, (_, i) => ({ name: String(i) }))
          : [{ name: "last" }];
      case "timeline":
        return [
          {
            event: "cross-referenced",
            source: {
              issue: {
                pull_request: {},
                html_url: "https://code.invalid/team/repo/pull/2",
                title: "fix",
              },
            },
          },
        ];
      default:
        return [];
    }
  });
  const scope: IssueScope = {
    tracker: "github",
    host: input.host,
    account: input.account,
    scope: input.repository,
  };
  const ref = { ...scope, key: "1" };
  assert.equal((await driver.identify()).account, input.account);
  assert.equal((await driver.list(scope)).issues.length, 1);
  await assert.rejects(driver.detail({ ...ref, key: "2" }), /pull_request/);
  await assert.rejects(driver.detail({ ...ref, scope: "fork/repo" }), /wrong_scope/);
  await assert.rejects(driver.detail({ ...ref, account: "different" }), /wrong_scope/);
  const detail = IssueDetail.parse(await driver.detail(ref));
  assert.equal(detail.labels[0]?.id, "old");
  assert.equal(detail.pulls[0]?.title, "fix");
  assert.equal((await driver.catalog(scope)).labels.at(-1)?.id, "last");
  await driver.write({ kind: "comment", ref, version: updated, body: "hello" });
  await driver.write({ kind: "transition", ref, version: updated, actionId: "closed" });
  assert.deepEqual(writes, [
    { method: "POST", resource: "comments", number: 1, body: { body: "hello" } },
    { method: "PATCH", resource: "issue", number: 1, body: { state: "closed" } },
  ]);
});
test("Linear resolves an issue in its team before a reaction, and reads my own reaction only", async () => {
  const page = { nodes: [], pageInfo: { hasNextPage: false } };
  const ref = {
    tracker: "linear",
    account: JSON.stringify(["org", "me"]),
    host: "linear.app",
    scope: "team",
    key: "A-1",
  } as const;
  const writes: unknown[] = [];
  const driver = linear({ tracker: "linear", secret: dummy }, async (_url, init) => {
    const { query, variables } = JSON.parse(String(init.body));
    const issue = {
      id: "uuid",
      team: { id: "team" },
      identifier: "A-1",
      title: "item",
      updatedAt: updated,
      state: { id: "1", name: "open" },
      priority: 0,
      labels: page,
      comments: page,
      attachments: page,
      reactions: [
        { emoji: "👍", user: { id: "me" } },
        { emoji: "👀", user: { id: "other" } },
      ],
    };
    if (query.includes("reactionCreate")) {
      writes.push(variables.input);
      return Response.json({ data: { reactionCreate: { success: true } } });
    }
    return Response.json({ data: { issue, team: { states: page } } });
  });
  const row = await driver.detail(ref);
  assert.deepEqual(row.reacted, ["👍"]);
  await driver.write({ kind: "react", ref, version: row.version, reaction: "🎉" });
  assert.deepEqual(writes, [{ issueId: "uuid", emoji: "🎉" }]);
});

test("Jira 展示真实的非子任务类型，无 Task 时可选其他类型，缺自定义字段只拒绝一次", async () => {
  const posted: unknown[] = [];
  const driver = jira(account, async (url, init) => {
    if (url.pathname.endsWith("/issuetypes"))
      return Response.json({
        total: 2,
        issueTypes: [
          { id: "4", name: "Help", subtask: false },
          { id: "5", name: "Child", subtask: true },
        ],
      });
    if (url.pathname.endsWith("/label")) return Response.json({ values: [], total: 0 });
    if (url.pathname.endsWith("/search")) return Response.json([]);
    assert.equal(init.method, "POST");
    posted.push(JSON.parse(String(init.body)).fields.issuetype.id);
    return Response.json({ errors: { customfield_1: "required" } }, { status: 400 });
  });
  const scope = { tracker: "jira", host: "desk.invalid", account: "me", scope: "ABC" } as const;
  assert.deepEqual((await driver.catalog(scope)).types, [{ id: "4", name: "Help" }]);
  await assert.rejects(
    driver.write({ kind: "create", scope, title: "new", typeId: "4" }),
    /rejected/,
  );
  assert.deepEqual(posted, ["4"]);
});
