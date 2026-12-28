import assert from "node:assert/strict";
import { test } from "node:test";
import type { EngineEvent } from "@olivercode/contracts";
import { Signals } from "../src/signals.ts";
import { fixture } from "./fixture.ts";

test("every split of a marker is hidden, and only a single exact current answer can finish", () => {
  const signals = new Signals();
  const request = signals.prompt("工作", true, true);
  const nonce = /本轮识别码 ([0-9a-f]{32})/.exec(request)?.[1];
  assert.ok(nonce);
  const old = `[[OC:${nonce}:BOTH]]`;
  assert.ok(!request.includes(old));
  for (let n = 0; n <= old.length; n++) {
    const fresh = new Signals();
    const id = /本轮识别码 ([0-9a-f]{32})/.exec(fresh.prompt("工作", true, true))?.[1];
    assert.ok(id && id !== nonce);
    const marker = `[[OC:${id}:BOTH]]`;
    const visible: string[] = [];
    for (const text of [marker.slice(0, n), marker.slice(n)])
      fresh.message({ type: "message", role: "assistant", text }, (e) => visible.push(e.text));
    const result = fresh.finish((e) => visible.push(e.text));
    assert.deepEqual(visible, []);
    assert.deepEqual(result, { met: true, quiet: true, empty: false });
  }
  for (const variant of [
    "stale",
    "thought",
    "echo",
    "quote",
    "duplicate",
    "suffix",
    "two-messages",
  ]) {
    const fresh = new Signals();
    const prompt = fresh.prompt(old, true, true);
    const marker = old.replace(nonce, /本轮识别码 ([0-9a-f]{32})/.exec(prompt)?.[1] ?? "");
    const visible: string[] = [];
    const text =
      variant === "stale"
        ? old
        : variant === "echo"
          ? prompt
          : variant === "quote"
            ? `举个例子\n${marker}`
            : variant === "duplicate"
              ? marker + marker
              : variant === "suffix"
                ? `${marker}仅为例子`
                : marker;
    if (variant === "two-messages")
      fresh.message({ type: "message", role: "assistant", text: "例如", messageId: "a" }, (e) =>
        visible.push(e.text),
      );
    for (const char of text)
      fresh.message(
        {
          type: "message",
          role: variant === "thought" ? "thought" : "assistant",
          text: char,
          messageId: "b",
        },
        (e) => visible.push(e.text),
      );
    const result = fresh.finish((e) => visible.push(e.text));
    assert.equal(result.met, false);
    assert.equal(result.quiet, false);
    assert.ok(!visible.join("").includes(marker) && !visible.join("").includes(old));
  }
});

test("if_needed handles empty, quiet, ordinary, quoted and failed answers without flashing a marker", async (t) => {
  const f = await fixture(t, {
    turns: [
      [{ op: "marker", value: "QUIET" }],
      [],
      [{ op: "text", text: "需要确认" }],
      [{ op: "marker", value: "QUIET", quote: true }],
      [{ op: "marker", value: "QUIET" }, { op: "crash" }],
      [],
    ],
  });
  await f.trust();
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  await f.send({
    type: "create",
    commandId: "c",
    taskId: "t",
    agentId: "test",
    projectDir: f.projectDir,
    text: "检查",
    report: "if_needed",
  });
  const first = await f.wait("completed");
  assert.equal(first.task.nothingToReport, true);
  assert.equal(first.task.unread, false);
  assert.ok(
    !events.some(
      (e) => e.type === "entry" && e.entry.kind === "message" && e.entry.role === "assistant",
    ),
  );
  for (const [index, quiet] of [true, false, false, false, false].entries()) {
    await f.send({
      type: "send",
      taskId: "t",
      commandId: String(index),
      text: "再检查",
      report: index === 4 ? "always" : "if_needed",
    });
    const result = await f.wait(index === 3 ? "failed" : "completed");
    assert.equal(!!result.task.nothingToReport, quiet);
    assert.equal(!!result.turns.at(-1)?.nothingToReport, quiet);
    assert.equal(result.task.unread, !quiet);
  }
  assert.ok(!JSON.stringify(events).includes("[[OC:"));
  await f.reopen();
  const replay = await f.send({ type: "events", after: 0 });
  assert.ok(!JSON.stringify(replay).includes("[[OC:"));
  assert.deepEqual(await f.send({ type: "search", text: "[[OC:" }), { type: "search", hits: [] });
});

test("user examples, tool inputs, quoted markers and reasoning do not meet a goal", async (t) => {
  const example = "[[OC:00000000000000000000000000000000:MET]]";
  const f = await fixture(t, {
    turns: [
      [{ op: "tool", input: { content: example } }],
      [{ op: "marker", value: "MET", quote: true }],
      [{ op: "marker", value: "MET", thought: true }],
    ],
  });
  await f.trust();
  await f.send({
    type: "create",
    commandId: "c",
    taskId: "t",
    agentId: "test",
    projectDir: f.projectDir,
    text: example,
    goal: { text: "核实" },
  });
  await t.waitFor(async () => assert.equal((await f.conversation()).task.goal?.state, "stuck"), {
    timeout: 30000,
    interval: 15,
  });
  assert.equal((await f.conversation()).turns.length, 3);
});

test("similar prose survives chunking and a result not requested this turn cannot silence it", () => {
  for (const report of [true, false]) {
    const signals = new Signals();
    signals.prompt("说明", false, report);
    const answer = "说明 [[OC:普通文字]] 与 [[OC:1234 使用不同格式 [";
    const visible: string[] = [];
    for (const text of answer)
      signals.message({ type: "message", role: "assistant", text }, (e) => visible.push(e.text));
    assert.deepEqual(
      signals.finish((e) => visible.push(e.text)),
      { empty: false, quiet: false, met: false },
    );
    assert.equal(visible.join(""), answer);
  }
  const fresh = new Signals();
  const id = /本轮识别码 ([0-9a-f]{32})/.exec(fresh.prompt("工作", false, true))?.[1];
  assert.ok(id);
  fresh.message({ type: "message", role: "assistant", text: `[[OC:${id}:BOTH]]` }, () =>
    assert.fail(),
  );
  assert.deepEqual(
    fresh.finish(() => assert.fail()),
    { empty: false, quiet: false, met: false },
  );
});
