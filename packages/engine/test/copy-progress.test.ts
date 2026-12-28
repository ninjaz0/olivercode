import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { EngineEvent } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

const create = (projectDir: string) =>
  ({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "start",
    text: "单独做",
    projectDir,
    copy: {},
  }) as const;
type Progress = Extract<EngineEvent, { type: "snapshot_progress" }>;
function progress(events: EngineEvent[], taskId: string) {
  return events.filter((e): e is Progress => e.type === "snapshot_progress" && e.taskId === taskId);
}

test("create and branch report copy bytes through the baseline separately from turn backups", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  const events: EngineEvent[] = [];
  f.engine.subscribe((e) => events.push(e));
  writeFileSync(join(f.projectDir, "中文.txt"), "四个汉字");
  writeFileSync(join(f.projectDir, "two.txt"), "abc");
  writeFileSync(join(f.projectDir, "empty"), "");
  const bytes = Buffer.byteLength("四个汉字abc");
  await f.trust();
  await f.send(create(f.projectDir));
  await f.wait("completed");
  await f.send({ type: "branch", taskId: "t", newTaskId: "b", commandId: "branch", copy: {} });
  for (const id of ["t", "b"]) {
    const copy = progress(events, id).filter((e) => e.progress.copying);
    const start = copy[0];
    const end = copy.at(-1);
    assert.ok(start && end);
    assert.equal(start.progress.files, 0);
    assert.equal(start.progress.bytes, 0);
    assert.ok(
      copy.some((e) => !e.progress.done && e.progress.files === 3 && e.progress.bytes === bytes),
    );
    assert.equal(end.progress.files, 3);
    assert.equal(end.progress.bytes, bytes);
    assert.equal(end.progress.done, true);
    assert.equal(copy.filter((e) => e.progress.done).length, 1);
    const ready = events.find(
      (e) =>
        e.type === "task" &&
        e.task.taskId === id &&
        e.task.workspace.kind === "copy" &&
        e.task.workspace.state === "ready",
    );
    assert.ok(
      ready && ready.seq < end.seq && copy.every((e) => e.progress.done || e.seq < ready.seq),
    );
    const backup = progress(events, id).filter((e) => !e.progress.copying);
    if (id === "t") assert.ok(backup.length && backup.every((e) => e.seq > end.seq));
    else assert.equal(backup.length, 0);
  }
});

test("stopping a preparation closes progress and cannot leak into the next turn", async (t) => {
  const f = await fixture(t, { turns: [[]] });
  for (let i = 0; i < 38; i++) writeFileSync(join(f.projectDir, String(i)), "内容");
  await f.trust();
  const events: EngineEvent[] = [];
  let stop: ReturnType<typeof f.send> | undefined;
  f.engine.subscribe((e) => {
    events.push(e);
    if (
      e.type === "snapshot_progress" &&
      e.progress.copying &&
      e.progress.files &&
      !e.progress.done
    )
      stop ??= f.send({ type: "stop", commandId: "stop", taskId: "t" });
  });
  await f.send(create(f.projectDir));
  await f.wait("stopped");
  await stop;
  const copy = progress(events, "t");
  assert.ok(copy.length && copy.every((e) => e.progress.copying));
  assert.equal(copy.at(-1)?.progress.done, true);
  assert.equal(copy.filter((e) => e.progress.done).length, 1);
  await f.create("next");
  await f.wait("completed", "next");
  assert.ok(progress(events, "next").every((e) => !e.progress.copying));
});
