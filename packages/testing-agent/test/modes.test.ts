import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentEvent } from "@olivercode/agents";
import { replayAgent, trace } from "../src/index.ts";

for (const name of ["codex", "claude"] as const)
  test(`${name} replays native planning, refusal and resumption without a permission card`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "native-plan-"));
    const events: AgentEvent[] = [];
    const agent = replayAgent(dir, name)(dir, (e) => events.push(e));
    t.after(async () => {
      await agent.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const status = await agent.status();
    assert.equal(status.capabilities.plan, true);
    assert.equal(status.capabilities.readOnly, true);
    assert.ok(status.configOptions.every((o) => !["mode", "collaboration_mode"].includes(o.id)));
    const session = await agent.newSession({}, "plan");
    await assert.rejects(agent.setConfig({ mode: "default" }), /unsupported_config/);
    await assert.rejects(agent.setConfig({ collaboration_mode: "default" }), /unsupported_config/);
    assert.equal(await agent.prompt("proposal"), "end_turn");
    assert.ok(!events.some((e) => e.type === "approval"));
    assert.equal(events.find((e) => e.type === "plan_exit")?.markdown, "先检查文档，再修改标题。");
    await agent.resume(session, "do");
    await agent.fork(session, { cursorId: "example", canFork: true, anchor: {} }, "plan");
    const log = trace(dir);
    if (name === "codex") {
      for (const op of ["new", "resume", "fork"]) {
        assert.ok(log.includes(`${op} mode=read-only`));
        assert.ok(log.includes(`${op} collaboration=${op === "resume" ? "default" : "plan"}`));
      }
      await agent.newSession({}, "readOnly");
      assert.equal(trace(dir).at(-1), "new collaboration=default");
    } else {
      assert.ok(log.includes("new mode=plan"));
      assert.ok(log.includes("resume mode=default"));
      assert.ok(log.includes("fork mode=plan"));
      const side = await agent.newSession({}, "readOnly");
      await agent.resume(side, "readOnly");
      for (const method of ["new", "resume"]) {
        const meta = trace(dir).filter((line) => line.startsWith(`${method} meta=`));
        assert.equal(meta.length, 1);
        assert.deepEqual(JSON.parse(meta[0]?.split("=")[1] ?? "").claudeCode.options, {
          tools: ["Read", "Glob", "Grep"],
          settingSources: [],
          skills: [],
          strictMcpConfig: true,
          allowDangerouslySkipPermissions: false,
          settings: { disableAllHooks: true, useAutoModeDuringPlan: false },
        });
      }
      assert.equal(await agent.prompt("proposal"), "end_turn");
    }
  });
