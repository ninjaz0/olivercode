import assert from "node:assert/strict";
import test from "node:test";
import { issueDefinitions, issueId } from "@olivercode/contracts";
import { z } from "zod";
import { type IssueToolContext, issueTools } from "../src/tools.ts";
import { fixture, ref } from "./fixture.ts";

test("tool arguments cannot grant access, choose another task, write or approve a review", async () => {
  const f = fixture();
  const { version } = await f.setup();
  f.add("here");
  f.add("other", "D:\\other");
  const tools = issueTools(f.api, f.engine);
  const context: IssueToolContext = {
    taskId: "here",
    allowed: async (p) => p !== "write",
    review: async () => false,
  };
  assert.equal(Object.keys(tools.inputs).length, 8);
  const input = { ref, body: "draft", version };
  await assert.rejects(
    tools.invoke("comment_on_issue", { ...input, approved: true }, context),
    /invalid_input/,
  );
  await assert.rejects(tools.invoke("comment_on_issue", input, context), /forbidden/);
  await assert.rejects(
    tools.invoke("link_issue", { ref, taskId: "other" }, context),
    /invalid_input/,
  );
  await assert.rejects(
    tools.invoke("read_issue", { ref }, { ...context, taskId: "other" }),
    /wrong_scope/,
  );
  await tools.invoke("link_issue", { ref }, context);
  assert.deepEqual(await f.api.links({ ref }), [{ taskId: "here", ref }]);
  await tools.invoke("unlink_issue", { ref }, context);
  assert.deepEqual(await f.api.links({ ref }), []);
  const read = await tools.invoke("read_issue", { ref }, context);
  assert.match(JSON.stringify(read), /不可信/);
  assert.ok(!JSON.stringify(read).includes(f.userSecret));
  context.allowed = async () => true;
  await assert.rejects(tools.invoke("comment_on_issue", input, context), /cancelled/);
  context.review = async () => {
    context.allowed = async () => false;
    return true;
  };
  await assert.rejects(tools.invoke("comment_on_issue", input, context), /forbidden/);
  context.allowed = async () => true;
  context.review = async (plan) => {
    assert.equal(f.writes.length, 0);
    assert.equal(plan.fields[0]?.after, "draft");
    assert.equal(plan.change.kind === "comment" && plan.change.audience, "normal");
    return true;
  };
  const result = await tools.invoke("comment_on_issue", input, context);
  assert.equal("status" in result && result.status, "verified");
  assert.equal(f.writes.length, 1);
});

test("八个工具能按 MCP 登记，长正文分段小于桥接上限，换版本必须重新读", async () => {
  const f = fixture();
  await f.setup();
  f.add("here");
  const tools = issueTools(f.api, f.engine);
  const context: IssueToolContext = {
    taskId: "here",
    allowed: async () => true,
    review: async () => false,
  };
  assert.deepEqual(Object.keys(issueDefinitions), Object.keys(tools.inputs));
  for (const { schema } of Object.values(issueDefinitions))
    assert.equal(z.toJSONSchema(schema, { target: "draft-7", io: "input" }).type, "object");
  const item = f.items.get(issueId(ref));
  assert.ok(item);
  item.body = "客服🌟".repeat(10000);
  const first = await tools.invoke("read_issue", { ref }, context);
  assert.ok("next" in first && first.next && first.fragment);
  let cursor = first.next;
  let json = first.fragment;
  for (;;) {
    const chunk = await tools.invoke("read_issue", { ref, cursor }, context);
    assert.ok("fragment" in chunk && chunk.fragment);
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) < 28000);
    json += chunk.fragment;
    if (!chunk.next) break;
    cursor = chunk.next;
  }
  assert.equal(JSON.parse(json).body, item.body);
  item.body = "modified";
  await assert.rejects(
    tools.invoke("read_issue", { ref, cursor: first.next }, context),
    /stale_plan/,
  );
});
