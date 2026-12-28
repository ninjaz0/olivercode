import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, type Entry, effectiveSettings, type Turn } from "@olivercode/contracts";
import { direction } from "./direction.ts";
import { visibleResponses } from "./visibility.ts";

test("先按任务再按项目选整轮显示，正在等待时和查找时都可读", () => {
  const settings = AppSettings.parse({
    projectSettings: { "D:/项目": { responseMode: "turn" } },
    taskSettings: { child: { projectDir: "D:/项目", responseMode: "stream" } },
  });
  assert.equal(effectiveSettings(settings, "d:\\项目", "main").responseMode, "turn");
  assert.equal(effectiveSettings(settings, "d:\\项目", "child").responseMode, "stream");
  const message = { turnId: "t", role: "assistant", kind: "message", text: "内容" } as Entry;
  const entries = [
    message,
    { ...message, role: "steering" } as Entry,
    message,
    { kind: "tool", turnId: "t" } as Entry,
  ];
  const turns = [{ turnId: "t", state: "running" } as Turn];
  assert.deepEqual(visibleResponses(entries, turns, true, false), [
    entries[0],
    entries[1],
    entries[3],
  ]);
  assert.equal(visibleResponses(entries, turns, true, true), entries);
  assert.equal(
    visibleResponses(entries, [{ turnId: "t", state: "awaiting_answer" } as Turn], true, false),
    entries,
  );
  assert.equal(visibleResponses(entries, turns, false, false), entries);
});
test("标题、段落按正文投票，网址、代码、路径不改变方向", () => {
  assert.equal(direction("Codex هذا هو العنوان الجديد"), "rtl");
  assert.equal(direction("https://a.b.c.d/e/f/g `const abc= very long` مرحبا بالعالم"), "rtl");
  assert.equal(direction("中文 D:\\文件\\a.txt"), "ltr");
  assert.equal(direction("...123!!!"), "ltr");
  assert.equal(direction("שלום עולם"), "rtl");
});
