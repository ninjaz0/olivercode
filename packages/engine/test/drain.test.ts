import assert from "node:assert/strict";
import { test } from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

for (const end of ["bad", "bad-exit", "crash", "exit", "complete", "stop"] as const) {
  test(`drain a single stdout burst in order before ${end}`, async (t) => {
    const { engine, trust, create, send, wait, agentDir } = await fixture(t, {
      turns: [[{ op: "burst", end }]],
    });
    await trust();
    let stop: ReturnType<typeof send> | undefined;
    const received: string[] = [];
    const off = engine.subscribe((event) => {
      if (event.type !== "entry") return;
      const entry = event.entry;
      if (entry.kind === "message" && entry.role === "assistant") {
        received.push(entry.text);
        if (end === "stop" && entry.text === "0")
          stop = send({ type: "stop", taskId: "t", commandId: "halt" });
      } else if (entry.kind === "tool") received.push(entry.status);
    });
    await create();
    const result = await wait(
      end === "stop" ? "stopped" : end === "complete" ? "completed" : "failed",
    );
    await stop;
    off();
    const messages = Array.from({ length: 10 }, (_, n) => String(n));
    assert.deepEqual(received, [...messages, "in_progress", "cancelled"]);
    assert.deepEqual(
      result.entries.flatMap((e) =>
        e.kind === "message" && e.role === "assistant" ? [e.text] : [],
      ),
      messages,
    );
    assert.ok(result.turns[0]?.after);
    assert.ok(result.entries.some((e) => e.kind === "tool" && e.status === "cancelled"));
    if (end === "stop") {
      assert.ok(
        result.entries.some((e) => e.kind === "approval" && e.approval.status === "cancelled"),
      );
      assert.ok(trace(agentDir).includes("cancel"));
      assert.ok(trace(agentDir).includes("late"));
    }
  });
}
