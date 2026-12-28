import assert from "node:assert/strict";
import test from "node:test";
import { OutputTails } from "../src/output.ts";

test("命令输出一万行只留尾部，按轮隔离、替换、增量查询和淘汰", () => {
  const hub = new OutputTails();
  const q = { type: "output", taskId: "task", turnId: "turn", toolCallId: "run" } as const;
  for (let i = 0; i < 10000; i++) hub.push("task", "turn", "run", `line ${i}\n`, true);
  const tail = hub.read(q);
  assert.ok(tail.type === "output" && tail.truncated && tail.tail?.endsWith("line 9999\n"));
  assert.equal(tail.tail?.length, 32768);
  assert.deepEqual(hub.read({ ...q, revision: tail.revision }), {
    type: "output",
    revision: tail.revision,
  });
  assert.deepEqual(hub.read({ ...q, turnId: "another" }), { type: "output", revision: 0 });
  hub.push("task", "turn", "run", "<script>");
  const r = hub.read(q);
  assert.ok(r.type === "output" && !r.truncated && r.tail === "<script>");
  for (let i = 0; i < 64; i++) hub.push("task", "turn", String(i), "next");
  assert.deepEqual(hub.read(q), { type: "output", revision: 0 });
});
