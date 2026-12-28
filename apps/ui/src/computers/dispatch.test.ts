import assert from "node:assert/strict";
import { test } from "node:test";
import type { Computer, RemoteReply } from "@olivercode/contracts";
import { mockComputers } from "../mock/computers.ts";
import { choose, issues, type Option } from "./dispatch.ts";

test("自动选机核对版本、授权范围、AI 状态、占用、偏好和在线率", async () => {
  const mock = mockComputers(new URLSearchParams("computers=1"));
  const peer = (await mock.overview({})).computers[0];
  assert.ok(peer?.grant);
  const make = (weight: Computer["weight"] = "normal"): Option => ({
    peer: { ...peer, hostId: crypto.randomUUID(), weight },
    project: {
      name: "订单",
      projectId: crypto.randomUUID(),
      agents: [{ agentId: "test", name: "测试", auto: false }],
    },
  });
  const a = make(),
    b = make("high"),
    c = make("manual"),
    d = make(),
    e = make(),
    f = make(),
    g = make(),
    h = make(),
    i = make();
  const options = [a, b, c, d, e, f, g, h, i];
  const checks = new Map<Option, Extract<RemoteReply, { type: "capacity" }>>();
  for (const o of options) checks.set(o, { type: "capacity", version: "a", load: 0 });
  const choices = () =>
    choose(
      options.map((o) => o.peer),
      options,
      a,
      "test",
      checks,
    );
  assert.equal(choices()[0]?.target, b);
  for (const o of [d, e, f, g, h, i]) o.peer.status = "offline";
  const why = (target: Option) => choices().find((r) => r.peer === target.peer)?.why;
  assert.equal(why(c), issues.manual);
  assert.ok(why(d));
  d.peer.status = "online";
  d.peer.grant = { ...peer.grant, taskIds: ["t"] };
  assert.equal(why(d), issues.blocked);
  checks.set(b, { type: "capacity", version: "b", load: 0 });
  assert.equal(why(b), issues.different);
  for (const issue of ["busy", "login", "quota", "memory"] as const) {
    checks.set(a, { type: "capacity", version: "a", load: 0, issue });
    assert.equal(why(a), issues[issue]);
    assert.ok(choices().every((r) => r.why));
  }
  checks.set(a, { type: "capacity", version: "a", load: 0 });
  checks.set(b, { type: "capacity", version: "a", load: 1 });
  assert.equal(choices()[0]?.target, a);
  b.peer.weight = "normal";
  a.peer.reliability = 0.5;
  checks.set(b, { type: "capacity", version: "a", load: 0 });
  assert.equal(choices()[0]?.target, b);
  checks.delete(a);
  assert.ok(choices().every((r) => r.why));
});
