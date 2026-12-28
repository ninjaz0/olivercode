import assert from "node:assert/strict";
import test from "node:test";
import { type GitHubOperation, ServiceError } from "@olivercode/contracts";
import { createGitHubRequest } from "../src/index.ts";

const scope = { repo: { host: "code.example.org", owner: "team", name: "site" }, account: "alice" };
test("工单接口固定主机和路径，严格验证正文、方法和工单编号", async () => {
  const calls: string[] = [];
  const request = createGitHubRequest(
    async (s) => {
      assert.deepEqual(s, scope);
      calls.push("verified");
    },
    async (host, path, _body, method) => {
      assert.equal(host, scope.repo.host);
      calls.push(`${method} ${path}`);
      return {};
    },
  );
  for (const op of [
    { resource: "issues", method: "POST", body: { title: "a", body: "b", unexpected: 1 } },
    { resource: "issues", method: "GET", headers: {} },
    { resource: "issue", method: "PATCH", number: 1, body: {} },
    { resource: "comments", method: "GET", number: -1 },
    { resource: "comments", method: "GET", number: "../user" },
    { resource: "issues", method: "DELETE" },
    { resource: "../../user", method: "POST", body: {} },
  ])
    await assert.rejects(request(scope, op as GitHubOperation), { code: "invalid_request" });
  await assert.rejects(
    request(scope, {
      method: "POST",
      resource: "comments",
      number: 2,
      body: { body: "ghp_fixture" },
    }),
    { code: "sensitive" },
  );
  assert.deepEqual(calls, []);
  await request(scope, { method: "GET", resource: "issues", page: 2, state: "open" });
  await request(scope, { method: "GET", resource: "timeline", number: 3 });
  await request(scope, {
    method: "PATCH",
    resource: "issue",
    number: 3,
    body: { state: "closed" },
  });
  assert.deepEqual(calls, [
    "verified",
    "GET repos/team/site/issues?per_page=100&page=2&state=open",
    "verified",
    "GET repos/team/site/issues/3/timeline?per_page=100&page=1",
    "verified",
    "PATCH repos/team/site/issues/3",
  ]);
});
test("请求取消和结果不明时不重试", async () => {
  let attempts = 0;
  const request = createGitHubRequest(
    async () => {},
    async () => {
      attempts++;
      throw new ServiceError("timeout");
    },
  );
  const op = { method: "POST", resource: "issues", body: { title: "预约", body: "故障" } } as const;
  await assert.rejects(request(scope, op, AbortSignal.abort()), { code: "cancelled" });
  await assert.rejects(request(scope, op), { code: "result_unknown" });
  assert.equal(attempts, 1);
});
