import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ConnectStatus, Task } from "@olivercode/contracts";
import type { Gate } from "../src/gateway.ts";
import { createConnect } from "../src/index.ts";
import { fixture, http } from "./util.ts";

test("同名服务的私密值、开关和会话互不串用，流式响应不泄漏登录和地址", async (t) => {
  const { machine, dir, draft } = await fixture(t);
  const events: string[] = [];
  const seen: string[] = [];
  const urls: string[] = [];
  for (const id of ["left", "right"]) {
    const url = await http(t, async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const call = JSON.parse(raw);
      seen.push(`${id}/${call.method}`);
      assert.equal(req.headers.authorization, `Bearer fake-${id}`);
      if (call.method !== "initialize")
        assert.equal(req.headers["mcp-session-id"], `session-${id}`);
      if (call.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        call.method === "initialize"
          ? { protocolVersion: call.params.protocolVersion }
          : call.method === "tools/list"
            ? {
                tools: [{ name: "demo", description: "查找文章", inputSchema: { type: "object" } }],
              }
            : {
                content: [
                  {
                    type: "text",
                    text: [
                      id,
                      req.headers.authorization,
                      req.headers["mcp-session-id"],
                      req.headers.host,
                      req.url,
                    ].join(" "),
                  },
                ],
              };
      res.writeHead(200, {
        "mcp-session-id": `session-${id}`,
        "content-type": "text/event-stream",
      });
      res.write(": ping\n\ndata: ");
      res.end(`${JSON.stringify({ jsonrpc: "2.0", id: call.id, result })}\n\n`);
    });
    urls.push(url);
  }
  const options = { ...machine, resolve: async () => ({ projectDir: dir, workDir: dir }) };
  const service = await createConnect(options);
  t.after(() => service.close());
  const api = service.handlers;
  service.subscribe((e) => events.push(JSON.stringify(e)));
  for (const [index, url] of urls.entries()) {
    const { planId } = await api.preview({
      draft: {
        ...draft,
        fields: [{ name: "Authorization" }],
        target: { kind: "url", url },
        start: "session",
      },
    });
    const key = await api.save({
      planId,
      values: [
        { name: "Authorization", value: index === 0 ? "Bearer fake-left" : "Bearer fake-right" },
      ],
    });
    const { reviewId } = await api.probe(key);
    await api.accept({ ...key, reviewId });
    if (index === 1)
      await api.change({
        target: { ...key, kind: "server" },
        choice: "on",
        context: { projectDir: dir },
      });
  }
  const status = ConnectStatus.parse(await api.status({ projectDir: dir }));
  assert.deepEqual(
    status.servers.map((s) => s.enabled),
    [false, true],
  );
  assert.doesNotMatch(JSON.stringify([status, events]), /fake-|session-/);
  seen.length = 0;
  const task = Task.parse({
    taskId: "one",
    turnId: "r",
    projectDir: dir,
    workDir: dir,
    agentId: "test",
    createdAt: 1,
    updatedAt: 1,
    state: "running",
    quota: { kind: "unknown" },
  });
  const signal = new AbortController().signal;
  const gate: Gate = {
    signal,
    live: () => true,
    publish() {},
    approve: async ({ readOnly }) => {
      assert.equal(readOnly, false);
      return () => true;
    },
  };
  const turn = service.gateway.bind(task, signal);
  turn.start();
  await t.waitFor(() => assert.ok(seen.includes("right/tools/list")));
  const menu = (await turn.handle({ name: "tool_search", args: {} }, gate)) as {
    untrusted: { id: string }[];
  };
  const id = menu.untrusted[0]?.id;
  assert.ok(id);
  const output = await turn.handle({ name: "tool_call", args: { id, input: {} } }, gate);
  assert.match(JSON.stringify(output), /right/);
  assert.doesNotMatch(JSON.stringify([menu, output]), /fake-|127\.0\.0\.1|session-/);
  assert.equal(seen.filter((s) => s === "right/initialize").length, 1);
  assert.ok(seen.every((s) => s.startsWith("right/")));
  await turn.close();
  await service.close();
  assert.doesNotMatch(await readFile(join(dir, "connect.json"), "utf8"), /fake-|session-/);
  const next = await createConnect(options);
  t.after(() => next.close());
  assert.equal((await next.handlers.status({})).servers[0]?.storage, "missing");
});
