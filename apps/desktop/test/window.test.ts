import assert from "node:assert/strict";
import { test } from "node:test";
import { AppSettings, Task } from "@olivercode/contracts";
import { active, notice, plain, waiting, working } from "../src/activity.ts";
import { fitPreview, fitWindow, QuitKeys } from "../src/window-state.ts";

test("macOS and Windows quit keys ignore auto-repeat, short presses and loss of focus", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  for (const mac of [false, true]) {
    const keys = new QuitKeys();
    let count = 0;
    const quit = () => count++;
    const down = {
      key: "q",
      type: "keyDown",
      control: !mac,
      meta: mac,
      alt: false,
      shift: false,
      isAutoRepeat: false,
    };
    const up = { ...down, type: "keyUp" };
    assert.equal(keys.handle(down, "hold", quit, !mac), false);
    assert.equal(keys.handle(down, "hold", quit, mac), true);
    t.mock.timers.tick(850);
    keys.handle(up, "hold", quit, mac);
    t.mock.timers.tick(1000);
    assert.equal(count, 0);
    keys.handle(down, "hold", quit, mac);
    keys.reset();
    t.mock.timers.tick(1000);
    assert.equal(count, 0);
    keys.handle(down, "hold", quit, mac);
    t.mock.timers.tick(500);
    keys.handle({ ...down, isAutoRepeat: true }, "hold", quit, mac);
    t.mock.timers.tick(400);
    assert.equal(count, 1);
    keys.handle(up, "hold", quit, mac);
    keys.handle(down, "twice", quit, mac);
    keys.handle({ ...down, isAutoRepeat: true }, "twice", quit, mac);
    assert.equal(count, 1);
    keys.handle(up, "twice", quit, mac);
    t.mock.timers.tick(1100);
    keys.handle(down, "twice", quit, mac);
    keys.handle(up, "twice", quit, mac);
    assert.equal(count, 1);
    keys.handle(down, "twice", quit, mac);
    assert.equal(count, 2);
    keys.handle(down, "once", quit, mac);
    assert.equal(count, 3);
  }
});

test("saved windows stay on screen, even on a secondary monitor with negative coordinates", () => {
  const area = { x: -1440, y: 25, width: 1440, height: 875 };
  assert.deepEqual(fitWindow(null, area), area);
  const small = fitWindow({ x: 90, y: 3999, width: 280, height: 150, maximized: false }, area);
  assert.deepEqual(small, { x: -1120, y: 240, width: 1120, height: 660 });
  assert.deepEqual(
    fitWindow({ x: -5000, y: -40, width: 3900, height: 2000, maximized: true }, area),
    area,
  );
  assert.deepEqual(fitPreview({ x: -1, y: -1, width: 2000, height: 980 }, 1120, 660), {
    x: 0,
    y: 48,
    width: 1120,
    height: 612,
  });
  assert.equal(fitPreview({ x: 2000, y: 48, width: 100, height: 40 }, 1120, 660), undefined);
});

test("approval notifications only lead to view, regardless of tool text", () => {
  const task = Task.parse({
    taskId: "t",
    turnId: "r",
    projectDir: "root",
    workDir: "root",
    agentId: "test",
    state: "awaiting_approval",
    title: "删除文件",
    pending: "要删除 3 个文件",
    quota: { kind: "unknown" },
    createdAt: 0,
    updatedAt: 0,
  });
  const prefs = AppSettings.parse({}).notify;
  assert.deepEqual(notice(task, prefs), {
    taskId: "t",
    title: "删除文件",
    body: "要删除 3 个文件",
    action: "查看",
  });
  assert.equal(notice(task, { ...prefs, waiting: false }), undefined);
  assert.equal(notice({ ...task, state: "completed" }, prefs)?.action, "看效果");
  assert.equal(plain("a\r\nb\u202ec"), "a  b c");
  assert.equal(waiting(task), true);
  assert.equal(active(task), true);
  assert.equal(working(task), false);
  assert.equal(working({ ...task, state: "awaiting_answer" }), false);
  assert.equal(working({ ...task, state: "queued" }), true);
  assert.equal(working({ ...task, state: "running" }), true);
  assert.equal(active({ ...task, state: "queued" }), true);
  assert.equal(active({ ...task, state: "login_required" }), true);
  assert.equal(active({ ...task, state: "completed" }), false);
});
test("a plan waits for the user, side questions and empty reports stay quiet", () => {
  const task = Task.parse({
    taskId: "t",
    projectDir: "/p",
    workDir: "/p",
    title: "记账",
    agentId: "test",
    state: "completed",
    turnId: "u",
    quota: { kind: "unknown" },
    createdAt: 0,
    updatedAt: 0,
  });
  const prefs = AppSettings.parse({}).notify;
  const planned = { ...task, planReady: "e" };
  assert.equal(waiting(planned), true);
  assert.equal(active(planned), false);
  assert.equal(notice(planned, prefs)?.body, "方案写好了，等你看");
  assert.equal(notice(planned, { ...prefs, waiting: false }), undefined);
  assert.equal(notice({ ...task, sideOf: "other" }, prefs), undefined);
  assert.equal(notice({ ...task, nothingToReport: true }, prefs), undefined);
  assert.notEqual(notice({ ...task, state: "failed", nothingToReport: true }, prefs), undefined);
  const goal = { text: "没有坏链接", round: 1, maxRounds: 10, state: "active" as const };
  assert.equal(notice({ ...task, goal }, prefs), undefined);
  assert.notEqual(notice({ ...task, goal: { ...goal, state: "met" } }, prefs), undefined);
  assert.notEqual(notice({ ...task, state: "awaiting_approval", goal }, prefs), undefined);
});
