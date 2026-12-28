/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, type EnginePort, Project, type Request, Task } from "@olivercode/contracts";
import { checkProject, scratch } from "../pages/start/NewProject.ts";
import { batch, command, failure, restoreBox, snooze } from "./commands.ts";
import { folders, itemKey, pathKey, selectRange, taskList } from "./list.ts";
import { meters } from "./quota.ts";
import { matchesShortcut, shortcutKeys, shortcuts } from "./shortcuts.ts";
import { text } from "./text.ts";

const base = Task.parse({
  taskId: "a",
  projectDir: "D:\\Foo",
  workDir: "D:\\Foo",
  turnId: "1",
  agentId: "test",
  quota: { kind: "unknown" },
  state: "running",
  createdAt: 1,
  updatedAt: 2,
});
const sidebar = AppSettings.parse({}).sidebar;
function makeEngine(fail?: string) {
  const calls: Request[] = [];
  const engine: EnginePort = {
    subscribe: () => () => {},
    request: async (q) => {
      calls.push(q);
      if (!("commandId" in q)) throw new Error(q.type);
      if ("taskId" in q && q.taskId === fail)
        return {
          type: "receipt",
          commandId: q.commandId,
          status: "failed",
          error: "not_implemented",
        };
      return { type: "receipt", commandId: q.commandId, status: "done" };
    },
  };
  return { calls, engine };
}

test("进度、文件夹、分组、折叠和筛选只改变显示，存档不出现在侧栏", () => {
  const tasks = new Map<string, Task>();
  const add = (id: string, patch: Partial<Task>) =>
    tasks.set(id, { ...base, taskId: id, ...patch });
  add("p", { pinned: true });
  add("w", { state: "awaiting_approval", groupId: "g" });
  add("d", { state: "completed", groupId: "missing", projectDir: "d:/foo/" });
  add("s", { box: "snoozed" });
  add("t", { box: "settled" });
  add("a", { box: "archived" });
  add("m", { folderMissing: true, projectDir: "D:\\Gone" });
  add("q", { state: "queued" });
  const lists = {
    tasks,
    groups: new Map([["g", { groupId: "g", name: "组", createdAt: 1 }]]),
    projects: new Map<string, Project>(),
  };
  const keys = (group: typeof sidebar.group, hiddenFolders: string[] = [], expand: string[] = []) =>
    taskList(lists, { ...sidebar, group, hiddenFolders }, false, new Set(expand)).map(itemKey);
  assert.deepEqual(keys("progress"), [
    "pinned",
    "task-p",
    "waiting",
    "task-w",
    "doing",
    "task-q",
    "stopped",
    "task-m",
    "completed",
    "task-d",
    "snoozed",
    "settled",
  ]);
  assert.deepEqual(keys("group").slice(0, 3), ["group-g", "task-w", "other"]);
  assert.deepEqual(keys("folder", ["d:/Foo"]), ["folder-d:\\gone", "task-m"]);
  assert.deepEqual(keys("folder", [], ["settled", "snoozed"]).slice(-4), [
    "snoozed",
    "task-s",
    "settled",
    "task-t",
  ]);
  assert.equal(tasks.size, 8);
});
test("盘符和共享路径比较忽略大小写，区分同名文件夹和区分大小写的系统", () => {
  assert.equal(pathKey("\\\\Server\\Folder\\"), pathKey("//server/folder"));
  assert.notEqual(pathKey("/work/Foo"), pathKey("/work/foo"));
  assert.notEqual(pathKey("D:\\App"), pathKey("C:\\App"));
  const p = Project.parse({ projectDir: "d:/foo/", trusted: true, recoveryPending: false });
  const directories = folders({
    projects: new Map([[p.projectDir, p]]),
    tasks: new Map([["a", base]]),
  });
  assert.deepEqual(directories, [
    { path: p.projectDir, trusted: true, pinned: false, at: base.updatedAt },
  ]);
});
test("Shift 选择按屏幕顺序，能跨越虚拟列表并在锚点消失时安全降级", () => {
  const ids = Array.from({ length: 600 }, (_, i) => String(i));
  assert.deepEqual(selectRange(ids, "599", "0"), ids);
  assert.deepEqual(selectRange(ids, "absent", "10"), ["10"]);
  assert.deepEqual(selectRange(ids, "3", "6"), ["3", "4", "5", "6"]);
});
test("发送整理命令不依赖撤销计时器，部分失败只撤销成功项，恢复稍后时间与置顶", async () => {
  const { calls, engine } = makeEngine("bad");
  const previous: Task = { ...base, box: "snoozed", wakeAt: Date.now() + 3600000, pinned: true };
  const next = { box: "settled" } as const;
  const op = batch([previous, { ...base, taskId: "bad" }], (t) =>
    command(engine, { type: "set_box", taskId: t.taskId, ...next }),
  );
  assert.equal(calls.length, 2);
  const result = await op;
  assert.deepEqual(result.done, [previous]);
  assert.equal(result.error, text.partial(1, 1));
  assert.equal(result.failed[0]?.taskId, "bad");
  await restoreBox(engine, previous, next, { ...base, ...next });
  assert.deepEqual(
    calls.slice(2).map((c) => c.type),
    ["set_box", "pin"],
  );
  const restore = calls[2];
  assert.ok(
    restore?.type === "set_box" && restore.wakeAt === previous.wakeAt && restore.box === "snoozed",
  );
  await assert.rejects(restoreBox(engine, previous, next, base), /changed/);
  assert.equal(calls.length, 4);
});
test("失败、冲突、已受理、被打断、错误编号均不能显示完成", async () => {
  const { engine } = makeEngine("a");
  const act = { type: "delete", taskId: "a" } as const;
  await assert.rejects(command(engine, act), (e) => failure(e) === text.unsupported);
  for (const status of ["accepted", "conflict", "interrupted", "done"] as const) {
    engine.request = async (q) => ({
      type: "receipt",
      commandId: status === "done" ? "other" : "commandId" in q ? q.commandId : "",
      status,
    });
    await assert.rejects(command(engine, act));
  }
  assert.equal(failure(new Error("mock_missing: files.makeScratch")), text.unsupported);
  assert.equal(failure(new Error("private/path")), text.rejected);
});
test("稍后提醒遵循本地日历，不定时间不带截止时间", () => {
  const morning = new Date(2026, 11, 28, 8, 30);
  assert.equal(snooze("monday", morning).wakeAt, +new Date(2026, 11, 28, 9));
  assert.equal(snooze("monday", new Date(2026, 11, 28, 10)).wakeAt, +new Date(2027, 0, 4, 9));
  assert.equal(snooze("tomorrow", morning).wakeAt, +new Date(2026, 11, 29, 9));
  assert.deepEqual(snooze("quota"), { box: "snoozed", wakeOnQuota: true });
  assert.deepEqual(snooze("never"), { box: "snoozed" });
});
test("不用文件夹先创建再信任，信任失败不返回可用目录", async () => {
  const { engine, calls } = makeEngine();
  const files = { makeScratch: async () => ({ projectDir: "D:\\temp" }) };
  assert.equal(await scratch({ engine, files }), "D:\\temp");
  assert.deepEqual(
    calls.map((q) => q.type),
    ["trust"],
  );
  engine.request = async () => {
    throw new Error("denied");
  };
  await assert.rejects(scratch({ engine, files }), /denied/);
});
test("子目录与大小写变体不能继承缓存的信任，须由引擎确认真实位置", async () => {
  const { engine } = makeEngine();
  const p = Project.parse({ projectDir: base.projectDir, trusted: true, recoveryPending: false });
  const projects = new Map([[p.projectDir, p]]);
  assert.ok((await checkProject({ engine }, projects, p.projectDir)).trusted);
  engine.request = async () => ({ type: "project", ...p, projectDir: "D:\\real", trusted: false });
  for (const dir of ["D:\\Foo\\Other", "D:\\foo"]) {
    assert.deepEqual(await checkProject({ engine }, projects, dir), {
      trusted: false,
      path: "D:\\real",
    });
  }
});
test("额度只使用供应方提供的数据，切换已用和剩余不改变低余额警示", () => {
  const quota = {
    kind: "known",
    pools: [
      {
        poolId: "one",
        meters: [
          { meterId: "1", usedPercent: 80 },
          { meterId: "2", remaining: 8, limit: 20 },
          { meterId: "3" },
        ],
      },
    ],
  } as const;
  const values = {
    kind: quota.kind,
    pools: quota.pools.map((p) => ({ ...p, meters: [...p.meters] })),
  };
  const left = meters(values, "left");
  assert.deepEqual(
    left.map((x) => x.value),
    ["20%", "8", text.unknown],
  );
  assert.equal(left[1]?.percent, undefined);
  assert.equal(meters(values, "used")[0]?.value, "80%");
  assert.ok(meters(values, "used")[0]?.low);
  assert.deepEqual(meters({ kind: "unknown" }, "left"), []);
});
test("快捷键显示和匹配使用同一份清单，区分 Windows 和 Mac 及额外修饰键", () => {
  assert.equal(new Set(shortcuts.map((s) => s.id)).size, shortcuts.length);
  assert.deepEqual(shortcutKeys("scratch", true), ["⌘", "Alt", "N"]);
  const event = {
    key: "n",
    code: "KeyN",
    ctrlKey: true,
    altKey: true,
    metaKey: false,
    shiftKey: false,
  };
  assert.ok(matchesShortcut(event, "scratch", false));
  assert.ok(!matchesShortcut(event, "new", false));
  assert.ok(!matchesShortcut(event, "scratch", true));
  assert.ok(
    matchesShortcut({ ...event, ctrlKey: false, metaKey: true, key: "~" }, "scratch", true),
  );
});

test("撤销不恢复过期提醒，较晚完成的旧操作不占据栈顶", async () => {
  const { calls, engine } = makeEngine("bad");
  await restoreBox(
    engine,
    { ...base, box: "snoozed", wakeAt: 1 },
    { box: "settled" },
    { ...base, box: "settled" },
  );
  const restore = calls[0];
  assert.ok(
    restore?.type === "set_box" && restore.box === "active" && restore.wakeAt === undefined,
  );
  const { addUndo } = await import("./undo.ts");
  const item = (order: number) => ({
    order,
    message: String(order),
    expires: order + 5000,
    run: async () => {},
  });
  const queue = addUndo(addUndo([item(2)], item(3), 4), item(1), 5);
  assert.deepEqual(
    queue.map((i) => i.order),
    [1, 2, 3],
  );
  assert.deepEqual(
    addUndo(queue, item(10), 5002).map((i) => i.order),
    [3, 10],
  );
});

test("连续撤销置顶和收好时，恢复位置与重新置顶都计入下次版本校验", async () => {
  const { engine, calls } = makeEngine();
  const { inverse } = await import("./commands.ts");
  const original = { ...base, sidebarRevision: 8 };
  const pinned = { ...original, pinned: true, pinnedAt: 100, sidebarRevision: 9 };
  await restoreBox(
    engine,
    pinned,
    { box: "settled" },
    { ...original, box: "settled", sidebarRevision: 10 },
  );
  await inverse(engine, original, { type: "pin", taskId: original.taskId, pinned: false });
  assert.deepEqual(
    calls.map((c) => ("expectedRevision" in c ? c.expectedRevision : undefined)),
    [10, 11, 12],
  );
});
