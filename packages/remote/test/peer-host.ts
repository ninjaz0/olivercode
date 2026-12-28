// Executed by the client test in a separate process. Never reads a user profile.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fixture, gitPath } from "../../engine/test/fixture.ts";
import { createRemote } from "../src/index.ts";

test("对方电脑", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "permission", kind: "edit", input: { path: "ok", content: "first" }, diffs: ["ok"] },
        { op: "text", text: "已处理" },
      ],
      [{ op: "echo" }],
    ],
  });
  const webDir = join(f.root, "web");
  mkdirSync(webDir);
  writeFileSync(join(webDir, "index.html"), "local");
  await f.trust();
  await f.create();
  await f.wait("awaiting_approval");
  let theme: "dark" | "light" | "system" = "system";
  writeFileSync(join(f.projectDir, "报告.md"), "完成本周月报".repeat(30000));
  writeFileSync(join(f.projectDir, ".env"), "secret");
  const server = createRemote({
    preferences: async (change) => {
      if (change) {
        if (change.expected !== theme) throw new Error("stale");
        theme = change.theme;
      }
      return theme;
    },
    picture: async () => "YQ==",
    resources: async () => ({ memory: 8192, available: 4096, parallel: 3 }),
    engine: {
      ...f.engine,
      async request(request) {
        const reply = await f.engine.request(request);
        // The fake adapter has no account. Model a confirmed login only in this projection.
        if (reply.type === "agents")
          for (const a of reply.agents) {
            a.status.installed = true;
            a.status.login = "authenticated";
          }
        return reply;
      },
    },
    incoming: {
      engine: f.engine,
      store: join(f.root, "incoming"),
      projects: join(f.root, "received"),
      gitPath,
      allow: () => true,
      before: async () => {},
      adopt: async () => {},
    },
    version: "1",
    dataDir: f.root,
    webDir,
    beforeFiles: async () => {},
    beforeWrite: async () => {},
  });
  try {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const socket = listener.address();
    assert.ok(socket && typeof socket !== "string");
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    const h = server.handlers;
    const start = async () => {
      const { planId } = await h.plan({ mode: "local", port: socket.port });
      await h.enable({ planId });
    };
    await start();
    process.send?.((await h.invite({})).computerUrl);
    await new Promise<void>((resolve, reject) => {
      process.on("disconnect", resolve);
      process.on("message", (message) => {
        void (async () => {
          const state = await h.status({});
          if (message === "allow") {
            const pending = state.pending;
            assert.ok(pending?.kind === "computer");
            await h.decide({
              allow: true,
              requestId: pending.requestId,
              permissions: [
                "progress",
                "details",
                "respond",
                "compose",
                "transfer",
                "preferences",
                "download",
              ],
              screens: ["t"],
            });
            return pending.digits;
          }
          if (message === "revoke") {
            const device = state.devices[0];
            assert.ok(device);
            await h.revoke({ deviceId: device.deviceId });
          }
          if (typeof message === "string" && message.startsWith("received:")) {
            const { task, entries } = await f.conversation(message.slice(9));
            assert.ok(task.peerDevice && task.permission === "ask" && !task.sessionId);
            assert.equal(existsSync(join(task.workDir, ".env")), false);
            assert.equal(existsSync(join(task.workDir, "跳过.txt")), false);
            return {
              size: statSync(join(task.workDir, "资料", "中文.txt")).size,
              git: existsSync(join(task.workDir, ".git", "HEAD")),
              summary: entries.some((e) => e.kind === "message" && e.text === "接下来核对账单"),
            };
          }
          if (message === "stop") await h.disable({});
          if (message === "restart") await start();
          if (message === "done") await f.wait("completed");
          if (typeof message === "string" && message.startsWith("finish:"))
            await f.wait("completed", message.slice(7));
          return true;
        })().then((value) => process.send?.(value), reject);
      });
    });
  } finally {
    if (process.connected) process.disconnect();
    await server.close();
  }
});
