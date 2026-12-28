import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import test from "node:test";
import { AppSettings, effectiveSettings } from "@olivercode/contracts";
import { fixture } from "../../engine/test/fixture.ts";

test("同项目的两项任务只有允许接着做的一项在正常退出后恢复", async (t) => {
  let prefs = AppSettings.parse({});
  const f = await fixture(
    t,
    { turns: [[{ op: "text", text: "工作中" }, { op: "hang" }], [{ op: "text", text: "已恢复" }]] },
    3,
    undefined,
    {
      resumeAfterRestart: (task) =>
        effectiveSettings(prefs, task.projectDir, task.taskId).resumeAfterRestart,
    },
  );
  const projectDir = await realpath(f.projectDir);
  prefs = AppSettings.parse({
    projectSettings: { [projectDir]: { resumeAfterRestart: true } },
    taskSettings: { second: { projectDir, resumeAfterRestart: false } },
  });
  await f.trust();
  await f.create("first");
  await t.waitFor(
    async () =>
      assert.ok(
        (await f.conversation("first")).entries.some(
          (e) => e.kind === "message" && e.text === "工作中",
        ),
      ),
    { timeout: 30000, interval: 15 },
  );
  await f.create("second");
  await f.wait("queued", "second");
  await f.reopen();
  assert.equal((await f.wait("completed", "first")).turns.length, 2);
  assert.equal((await f.wait("interrupted", "second")).turns.length, 1);
});
