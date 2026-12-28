import assert from "node:assert/strict";
import { test } from "node:test";
import { AppSettings, scheduleTime } from "@olivercode/contracts";
import { snoozeTimes } from "../src/reminders.ts";
import { fixture } from "./fixture.ts";

const preset = { presetId: "tomorrow", label: "明早", days: 1, time: "09:00" };
test("snooze uses exactly the schedule calendar across gaps and folds", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    for (const [day, time] of [
      ["2026-03-07", "02:30"],
      ["2026-10-31", "01:30"],
    ] as const) {
      const now = +new Date(`${day}T12:00:00`);
      const expected = scheduleTime({ kind: "daily", time }, now);
      for (const days of [1, 0])
        assert.equal(snoozeTimes([{ ...preset, time, days }], now)[0]?.wakeAt, expected);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  assert.throws(() => AppSettings.parse({ snoozePresets: [preset, preset] }));
});
test("preset changes never retime a saved wake and stale preset ids cannot be used", async (t) => {
  const f = await fixture(t, { turns: [[]] }, 3, undefined, { snoozePresets: [preset] });
  await f.trust();
  await f.create();
  await f.wait("completed");
  const times = await f.send({ type: "snooze_times" });
  assert.ok(times.type === "snooze_times");
  const c = {
    type: "set_box",
    taskId: "t",
    commandId: "later",
    box: "snoozed",
    presetId: preset.presetId,
  } as const;
  await f.send(c);
  await f.engine.updateSettings({ snoozePresets: [] });
  await assert.rejects(f.send({ ...c, commandId: "gone" }), /unknown_preset/);
  await f.send(c);
  await f.reopen();
  assert.equal((await f.conversation()).task.wakeAt, times.times[0]?.wakeAt);
});
