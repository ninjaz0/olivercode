import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "./fixture.ts";

test("concurrent neighbour moves, partial results and group order survive restart", async (t) => {
  const f = await fixture(t, { turns: [[], [], [], []] });
  await f.trust();
  for (const id of ["a", "b", "c", "d"]) {
    await f.create(id);
    await f.wait("completed", id);
  }
  for (const groupId of ["g", "h"])
    await f.send({ type: "save_group", groupId, commandId: groupId, name: groupId });
  await f.send({
    type: "move_group",
    groupId: "h",
    commandId: "hg",
    anchor: { id: "g", side: "before" },
  });
  await f.send({ type: "save_group", groupId: "h", commandId: "rename", name: "新组" });
  const base = {
    type: "move_tasks",
    groupId: "h",
    commandId: "first",
    taskIds: ["a", "deleted", "b"],
  } as const;
  const moved = await f.send({ ...base, taskIds: [...base.taskIds] });
  assert.ok(moved.type === "receipt");
  assert.deepEqual(moved.results, [
    { taskId: "a" },
    { taskId: "deleted", error: "not_found" },
    { taskId: "b" },
  ]);
  await Promise.all(
    ["c", "d"].map((id) =>
      f.send({ ...base, commandId: id, taskIds: [id], anchor: { id: "b", side: "before" } }),
    ),
  );
  const stale = await f.send({
    ...base,
    commandId: "stale",
    taskIds: ["a"],
    anchor: { id: "gone", side: "after" },
  });
  assert.ok(stale.type === "receipt" && stale.results?.[0]?.error === "stale_anchor");
  await f.reopen();
  const groups = await f.send({ type: "groups" });
  assert.ok(
    groups.type === "groups" && groups.groups.find((g) => g.name === "新组")?.manualOrder === 0,
  );
  const tasks = await f.send({ type: "tasks" });
  assert.ok(tasks.type === "tasks");
  assert.deepEqual(
    tasks.tasks
      .filter((e) => e.groupId === "h")
      .sort((a, b) => (a.manualOrder ?? 0) - (b.manualOrder ?? 0))
      .map((t) => t.taskId),
    ["a", "c", "d", "b"],
  );
  assert.deepEqual(await f.send({ ...base, taskIds: [...base.taskIds] }), moved);
});
