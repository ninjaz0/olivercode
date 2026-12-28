import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSettings } from "@olivercode/contracts";
import { projectNumber } from "../../engine/src/app-tools.ts";
import { fixture, temporary } from "../../engine/test/fixture.ts";
import { createFlows, createSchedules, systemClock } from "../../schedules/src/index.ts";
import { type Script, trace } from "../../testing-agent/src/index.ts";
import type { AppServices } from "../src/index.ts";

const mcp = {
  command: process.execPath,
  script: fileURLToPath(new URL("../src/bridge.ts", import.meta.url)),
};
function app(name: string, args: Record<string, unknown> = {}, count = 1) {
  return { op: "mcp", name: "app", args: { name, args }, count } as const;
}
async function setup(
  t: TestContext,
  turns: Script["turns"] | ((root: string) => Script["turns"]),
  appSettings?: () => AppSettings,
) {
  const temp = temporary(t);
  const services: AppServices = {};
  const f = await fixture(
    t,
    {
      mcp: true,
      turns: typeof turns === "function" ? turns(realpathSync.native(temp.root)) : turns,
    },
    3,
    temp,
    { mcp, appTools: () => services, appSettings },
  );
  await f.trust();
  async function create(text: string, id = "t", permission: "ask" | "all" = "ask") {
    return f.send({
      type: "create",
      taskId: id,
      text,
      projectDir: f.projectDir,
      agentId: "test",
      permission,
      commandId: randomUUID(),
    });
  }
  async function approve(optionId = "once") {
    const a = (await f.wait("awaiting_approval")).entries.find(
      (e) => e.kind === "approval" && e.approval.status === "pending",
    );
    assert.ok(a?.kind === "approval");
    assert.equal(a.approval.toolKind, "olivercode");
    const r = await f.send({
      type: "approve",
      taskId: "t",
      commandId: randomUUID(),
      requestId: a.approval.requestId,
      optionId,
    });
    assert.ok(r.type === "receipt" && r.status === "done");
    return a.approval;
  }
  async function tasks() {
    const res = await f.send({ type: "tasks" });
    assert.equal(res.type, "tasks");
    return res.tasks;
  }
  const calls = () => trace(f.agentDir).filter((v) => v.startsWith("mcp app"));
  return { ...f, services, create, approve, tasks, calls, cleanup: temp.cleanup };
}
test("同一目录带附件发话，同意卡列明接收方和文件，重复发送只排一次", async (t) => {
  const f = await setup(t, [
    [],
    [app("send_attachments", { taskId: "target", text: "复核", files: ["日报.md"] }, 2)],
    [],
  ]);
  writeFileSync(join(f.projectDir, "日报.md"), "sample");
  await f.create("接收", "target");
  await f.wait("completed", "target");
  await f.create("发送", "t", "all");
  const card = await f.approve();
  assert.match(card.command ?? "", /日报\.md/);
  await f.wait("completed");
  await t.waitFor(async () => assert.equal((await f.conversation("target")).turns.length, 2), {
    timeout: 8000,
  });
  const result = await f.wait("completed", "target");
  const sent = result.entries.filter((e) => e.kind === "message" && e.attachments?.length);
  assert.equal(sent.length, 1);
  const entry = sent[0];
  assert.ok(entry?.kind === "message");
  assert.deepEqual(entry.attachments, [{ type: "file", path: "日报.md" }]);
  assert.match(entry.text, /另一条 AI.*\n复核/);
});
test("附件替换、越出目录和越权时没有投递，反馈只在确认后留下本地草稿", async (t) => {
  const f = await setup(t, [
    [],
    [],
    [
      app("send_attachments", { taskId: "target", text: "查看", files: ["日报.md"] }),
      app("send_attachments", { taskId: "target", text: "查看", files: ["../x"] }),
      app("send_attachments", { taskId: "wide", text: "查看", files: ["日报.md"] }),
      app("feedback", { title: "开关问题", body: "重启后未保留" }),
      app("feedback", { title: "排版问题", body: "一列跑到了右侧" }),
    ],
  ]);
  const path = join(f.projectDir, "日报.md");
  writeFileSync(path, "sample");
  await f.create("接收", "target");
  await f.wait("completed", "target");
  await f.create("接收", "wide", "all");
  await f.wait("completed", "wide");
  await f.create("发送");
  await f.wait("awaiting_approval");
  writeFileSync(path, "changed contents");
  await f.approve();
  await f.approve("deny");
  await f.approve();
  const result = await f.wait("completed");
  assert.equal((await f.conversation("target")).turns.length, 1);
  assert.equal((await f.conversation("wide")).turns.length, 1);
  assert.deepEqual(f.calls(), [...Array(4).fill("mcp app denied"), "mcp app ok"]);
  const saved = result.entries.filter((e) => e.kind === "message" && e.role === "assistant");
  assert.match(JSON.stringify(saved), /一列跑到了右侧/);
  assert.doesNotMatch(JSON.stringify(saved), /重启后未保留/);
});

test("店长每天早上汇总订单，一次同意只落一条安排", async (t) => {
  const f = await setup(t, [
    [
      app(
        "schedule_task",
        {
          text: "汇总昨天的订单，生成表格",
          title: "订单早报",
          cadence: { kind: "daily", time: "09:00" },
        },
        2,
      ),
      app("list_schedules"),
    ],
  ]);
  const schedules = createSchedules({
    dir: join(f.root, "timers"),
    engine: f.engine,
    clock: systemClock,
    agentAvailable: () => true,
    tools: {
      list: async () => {
        throw new Error("no tool");
      },
      prepare: async () => {
        throw new Error("no tool");
      },
    },
  });
  f.cleanup.defer(() => schedules.close());
  f.services.schedules = schedules.handlers;
  await f.create("帮我每天早上汇总订单");
  await f.wait("awaiting_approval");
  assert.equal((await schedules.handlers.list({})).schedules.length, 0);
  const start = performance.now();
  const card = await f.approve();
  assert.match(card.title, /每天 09:00/);
  assert.match(card.command ?? "", /订单早报/);
  assert.match(card.command ?? "", /每次都问.*到点后遇到要同意的操作会停下等你/s);
  await f.wait("completed");
  const list = (await schedules.handlers.list({})).schedules;
  console.log("定时确认到完成，毫秒", Math.round(performance.now() - start));
  assert.equal(list.length, 1);
  assert.equal(list[0]?.permission, "ask");
  assert.ok(list[0]?.enabled && list[0]?.nextAt && list[0]?.catchUp);
  assert.equal(list[0]?.projectDir, realpathSync.native(f.projectDir));
  assert.deepEqual(f.calls(), Array(3).fill("mcp app ok"));
});
test("客服按指定顺序归组，含当前任务和重送，只有一张卡", async (t) => {
  const taskIds = ["a", "t", "b"];
  const f = await setup(t, [
    [],
    [],
    [
      app("list_tasks"),
      app("search_tasks", { text: "退款" }),
      app("read_task", { taskId: "a" }),
      app("group_tasks", { taskIds, name: "售后" }, 2),
      // Sent after the first two have finished, as a slow retry would be.
      app("group_tasks", { taskIds, name: "售后" }),
    ],
  ]);
  let current = AppSettings.parse({});
  f.services.settings = {
    current: () => current,
    presets: [],
    save: async (p) => {
      current = AppSettings.parse({ ...current, ...p });
    },
  };
  for (const [id, text] of [
    ["a", "退款"],
    ["b", "换货"],
  ] as const) {
    await f.create(text, id);
    await f.wait("completed", id);
  }
  await f.create("补发。把这三个任务归到售后组");
  await f.wait("awaiting_approval");
  const start = performance.now();
  const card = await f.approve();
  assert.match(card.command ?? "", /退款.*补发.*换货/s);
  const r = await f.wait("completed");
  console.log("分组确认到完成，毫秒", Math.round(performance.now() - start));
  assert.equal(r.entries.filter((e) => e.kind === "approval").length, 1);
  const groups = await f.send({ type: "groups" });
  assert.equal(groups.type, "groups");
  assert.equal(groups.groups.length, 1);
  const members = (await f.tasks()).filter((task) => task.groupId === groups.groups[0]?.groupId);
  assert.deepEqual(
    members.sort((a, b) => (a.manualOrder ?? 0) - (b.manualOrder ?? 0)).map((t) => t.taskId),
    taskIds,
  );
  assert.equal(current.sidebar.group, "group");
  assert.deepEqual(f.calls(), Array(6).fill("mcp app ok"));
});
test("开发者开一个修复任务，重送只启动一次，独立任务不能再套娃", async (t) => {
  const launch = app("launch_tasks", { tasks: [{ text: "修复导出失败", title: "修导出" }] }, 2);
  const f = await setup(t, [[launch], [launch]]);
  await f.create("开一个新任务去修那个问题");
  await f.wait("awaiting_approval");
  assert.equal((await f.tasks()).length, 1);
  const start = performance.now();
  const card = await f.approve();
  assert.match(card.command ?? "", /修复导出失败/);
  await f.wait("completed");
  const tasks = await f.tasks();
  console.log("开任务确认到可见，毫秒", Math.round(performance.now() - start));
  assert.equal(tasks.length, 2);
  const child = tasks.find((t) => t.taskId !== "t");
  assert.ok(child);
  assert.equal(child.permission, "ask");
  assert.ok(!child.delegate && !child.secret);
  const c = await f.wait("completed", child.taskId);
  assert.ok(
    c.entries.some(
      (e) =>
        e.kind === "message" &&
        e.role === "assistant" &&
        !e.attachments?.length &&
        e.text.includes("修复导出失败"),
    ),
  );
  assert.equal((await f.tasks()).length, 2);
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok", "mcp app denied", "mcp app denied"]);
});
test("同文件夹等任务，结束后只唤醒一次，按原任务的同意规则继续动手", async (t) => {
  const f = await setup(t, [
    [app("update_task", { taskId: "t", pinned: true }), app("wait_task", { taskId: "child" })],
    [],
    [app("read_task", { taskId: "child" }), app("update_task", { taskId: "t", title: "已汇总" })],
  ]);
  await f.create("等它结束后改名为已汇总");
  await f.wait("awaiting_approval");
  await f.create("等上一个任务让出文件夹", "child");
  await f.approve("task");
  await f.wait("completed", "child");
  await t.waitFor(() => assert.equal(f.calls().length, 4), { timeout: 8000 });
  const r = await f.wait("completed");
  assert.equal(r.task.title, "已汇总");
  assert.equal(r.turns.length, 2);
  assert.equal(r.turns[1]?.helperNotice, true);
  assert.equal(r.entries.filter((e) => e.kind === "approval").length, 1);
  assert.deepEqual(f.calls(), Array(4).fill("mcp app ok"));
  assert.equal((await f.tasks()).length, 2);
});
test("跨项目等待完成后可在当前项目继续，不在通知轮跨项目读对话", async (t) => {
  const f = await setup(t, (root) => {
    const target = { project: projectNumber(join(root, "仓库")), taskId: "stock" };
    return [
      [app("update_task", { taskId: "stock", pinned: true })],
      [app("wait_task", target)],
      [app("read_task", target), app("update_task", { taskId: "t", title: "已核对库存" })],
    ];
  });
  const other = join(realpathSync.native(f.root), "仓库");
  mkdirSync(other);
  await f.trust(other);
  await f.send({
    type: "create",
    projectDir: other,
    taskId: "stock",
    agentId: "test",
    text: "库存",
    commandId: randomUUID(),
  });
  const a = (await f.wait("awaiting_approval", "stock")).entries.find((e) => e.kind === "approval");
  assert.ok(a?.kind === "approval");
  await f.create("等仓库完成后改名", "t", "all");
  await f.approve("once");
  await f.wait("completed");
  await f.send({
    type: "approve",
    taskId: "stock",
    optionId: "once",
    requestId: a.approval.requestId,
    commandId: randomUUID(),
  });
  await f.wait("completed", "stock");
  await t.waitFor(async () => assert.equal((await f.conversation()).turns.length, 2), {
    timeout: 8000,
  });
  assert.equal((await f.wait("completed")).task.title, "已核对库存");
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok", "mcp app denied", "mcp app ok"]);
});
test("交付文字、文件和结构化结果不用点同意，参数错误和拒绝只回给 AI", async (t) => {
  const text = app("send_to_user", { text: "已收到" });
  const f = await setup(t, [
    [
      text,
      text,
      app("update_task", { taskId: "t", pinned: "不应出现在对话里" }),
      app("send_to_user", { text: "已处理" }),
      app("update_task", { taskId: "t", title: "不改名" }),
      app("update_task", { taskId: "t", title: "不改名" }),
    ],
    [
      text,
      app("submit_output", { fields: { count: "number" }, data: { count: "1" } }),
      app("submit_output", { fields: { count: "number" }, data: { count: 1 } }),
      app("send_to_user", { file: "../out.txt" }),
      app("send_to_user", { file: "链接.txt" }),
      app("send_to_user", { file: "订单.txt" }),
    ],
  ]);
  writeFileSync(join(f.projectDir, "订单.txt"), "订单");
  writeFileSync(join(f.root, "原件.txt"), "不能交付");
  linkSync(join(f.root, "原件.txt"), join(f.projectDir, "链接.txt"));
  await f.create("交付");
  assert.equal((await f.approve("deny")).title, "修改任务");
  assert.equal((await f.wait("completed")).task.title, "交付");
  await f.send({ type: "send", taskId: "t", commandId: randomUUID(), text: "继续" });
  const { entries } = await f.wait("completed");
  assert.ok(
    entries.some(
      (e) =>
        e.kind === "message" &&
        e.attachments?.[0]?.type === "file" &&
        e.attachments[0].path === "订单.txt",
    ),
  );
  assert.ok(entries.some((e) => e.kind === "message" && e.text.includes('"count": 1')));
  assert.equal(entries.filter((e) => e.kind === "approval").length, 1);
  const replies = entries.filter((e) => e.kind === "message" && e.role === "assistant");
  assert.equal(replies.length, 5);
  assert.equal(f.calls().filter((c) => c === "mcp app denied").length, 6);
  assert.doesNotMatch(JSON.stringify(replies), /用户没有同意|修正|参数|不应出现在|链接.txt/);
});
test("临时失败可以重试，深浅深按最新操作执行，同类许可可跨轮复用", async (t) => {
  const dark = app("set_theme", { theme: "dark" });
  const light = app("set_theme", { theme: "light" });
  const f = await setup(t, [[dark, dark, light, dark], [light]]);
  let current = AppSettings.parse({});
  const changes: string[] = [];
  f.services.settings = {
    current: () => current,
    presets: [],
    save: async (patch) => {
      changes.push(patch.theme ?? "");
      if (changes.length === 1) throw new Error("offline");
      current = AppSettings.parse({ ...current, ...patch });
    },
  };
  await f.create("改主题");
  assert.ok((await f.approve("task")).options.some((o) => o.name === "这个任务里都允许"));
  await f.wait("completed");
  assert.deepEqual(changes, ["dark", "dark", "light", "dark"]);
  assert.equal(current.theme, "dark");
  await f.send({ type: "send", taskId: "t", commandId: randomUUID(), text: "调成浅色" });
  const { entries } = await f.wait("completed");
  assert.equal(entries.filter((e) => e.kind === "approval").length, 1);
  assert.equal(current.theme, "light");
  assert.deepEqual(f.calls(), ["mcp app denied", ...Array(4).fill("mcp app ok")]);
});
test("全部不问的本机修改不出卡，仍不能改权限或删除", async (t) => {
  const f = await setup(t, [
    [
      app("update_task", { taskId: "t", title: "改好了" }),
      app("set_permission", { permission: "all" }),
      app("delete_project"),
    ],
  ]);
  await f.create("开始", "t", "all");
  const r = await f.wait("completed");
  assert.equal(r.task.title, "改好了");
  assert.ok(!r.entries.some((e) => e.kind === "approval"));
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app denied", "mcp app denied"]);
});
test("新任务默认沿用当前权限，也可以主动收紧，不得放宽", async (t) => {
  const f = await setup(t, [
    [app("launch_tasks", { permission: "all", tasks: [{ text: "不能越权" }] })],
    [
      app("launch_tasks", { tasks: [{ text: "自动做" }] }),
      app("launch_tasks", { permission: "ask", tasks: [{ text: "先确认" }] }),
    ],
    [],
    [],
  ]);
  await f.create("先检查");
  await f.wait("completed");
  assert.deepEqual(f.calls(), ["mcp app denied"]);
  await f.create("修复", "owner", "all");
  const result = await f.wait("completed", "owner");
  assert.ok(!result.entries.some((e) => e.kind === "approval"));
  const tasks = await f.tasks();
  assert.equal(tasks.length, 4);
  assert.equal(tasks.find((t) => t.title === "自动做")?.permission, "all");
  assert.equal(tasks.find((t) => t.title === "先确认")?.permission, "ask");
  for (const task of tasks) await f.wait("completed", task.taskId);
});
test("发送工作和加队列按双方权限比较，只有超出当前权限才逐次核对", async (t) => {
  const f = await setup(t, [
    [],
    [
      app("send_task", { taskId: "target", text: "核对" }),
      app("queue", { taskId: "target", action: "add", text: "复查" }),
    ],
    [
      app("send_task", { taskId: "target", text: "清点" }),
      app("queue", { taskId: "target", action: "add", text: "复核" }),
    ],
    [],
    [],
  ]);
  await f.create("接收", "target", "all");
  await f.wait("completed", "target");
  await f.create("发给权限更宽的任务");
  for (const _ of [1, 2]) {
    const card = await f.approve("deny");
    assert.match(card.command ?? "", /全部不问.*每次都问/s);
    assert.deepEqual(
      card.options.map((o) => o.optionId),
      ["once", "deny"],
    );
  }
  await f.wait("completed");
  await f.create("同样权限可以直接交给它", "wide", "all");
  assert.ok(!(await f.wait("completed", "wide")).entries.some((e) => e.kind === "approval"));
  await t.waitFor(async () => assert.equal((await f.conversation("target")).turns.length, 3), {
    timeout: 8000,
  });
  await f.wait("completed", "target");
  assert.deepEqual(f.calls(), ["mcp app denied", "mcp app denied", "mcp app ok", "mcp app ok"]);
});
test("共享派出名额，派出前约定的交付字段不能由接收方悄悄更改", async (t) => {
  const f = await setup(t, [
    [
      app("launch_tasks", {
        tasks: [
          { text: "数数", output: { count: "number" } },
          { text: "看日志" },
          { text: "核对退款" },
          { text: "核对发票" },
        ],
      }),
      app("launch_tasks", { tasks: [{ text: "超出名额" }] }),
    ],
    [app("submit_output", { fields: { total: "number" }, data: { total: 1 } })],
  ]);
  await f.create("分头处理");
  const card = await f.approve();
  assert.match(card.command ?? "", /交付字段.*count/);
  const r = await f.wait("completed");
  assert.ok(!r.entries.some((e) => e.kind === "message" && e.text.includes("4 个任务")));
  const list = await f.tasks();
  assert.equal(list.length, 5);
  for (const item of list) await f.wait("completed", item.taskId);
  assert.equal(f.calls().filter((a) => a === "mcp app denied").length, 2);
  const child = list.find((i) => i.title === "数数");
  assert.ok(child);
  assert.ok(
    !(await f.conversation(child.taskId)).entries.some(
      (e) => e.kind === "message" && e.text.includes("派出时约定"),
    ),
  );
});
test("强制停止只关闭选定任务的转接器，留下发起者并保留副本", async (t) => {
  const f = await setup(t, [
    [{ op: "hang" }],
    [app("copy_status", { taskId: "slow" }), app("force_stop", { taskId: "slow" })],
  ]);
  await f.send({
    type: "create",
    taskId: "slow",
    commandId: randomUUID(),
    agentId: "test",
    text: "独立副本",
    projectDir: f.projectDir,
    copy: {},
  });
  await t.waitFor(() => assert.ok(trace(f.agentDir).includes("prompt")), { timeout: 5000 });
  await f.create("停下副本的工作");
  assert.match((await f.approve()).title, /强制停止/);
  const stopped = await f.wait("stopped", "slow");
  assert.equal(stopped.task.workspace.kind, "copy");
  await f.wait("completed");
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok"]);
});
test("给已有任务排工作并自动送达，接收轮不会把 AI 的留言当作用户授权", async (t) => {
  const f = await setup(t, [
    [],
    [app("send_task", { taskId: "existing", text: "核对快递单" })],
    [app("queue", { action: "add", taskId: "existing", text: "继续自派" })],
  ]);
  await f.create("整理快递", "existing");
  await f.wait("completed", "existing");
  await f.create("请上个任务核对快递单");
  await f.approve();
  await f.wait("completed");
  const other = await f.wait("completed", "existing");
  assert.ok(
    other.entries.some(
      (e) => e.kind === "message" && e.role === "assistant" && e.text.includes("核对快递单"),
    ),
  );
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app denied"]);
});
test("同一轮等两项，第二项晚于第一次通知也能唤醒", async (t) => {
  const f = await setup(t, [
    [
      app("update_task", { taskId: "t", pinned: true }),
      app("wait_task", { taskId: "one" }),
      app("wait_task", { taskId: "two" }),
    ],
    [app("update_task", { taskId: "one", pinned: true })],
    [app("update_task", { taskId: "two", pinned: true })],
    [app("list_tasks")],
    [app("list_tasks")],
  ]);
  await f.create("等两项");
  await f.wait("awaiting_approval");
  for (const id of ["one", "two"]) {
    await f.send({
      type: "create",
      taskId: id,
      commandId: randomUUID(),
      agentId: "test",
      projectDir: f.projectDir,
      text: id,
      copy: {},
    });
    await f.wait("awaiting_approval", id);
  }
  await f.approve();
  await f.wait("completed");
  for (const [i, taskId] of ["one", "two"].entries()) {
    const entry = (await f.conversation(taskId)).entries.find((e) => e.kind === "approval");
    assert.ok(entry?.kind === "approval");
    await f.send({
      type: "approve",
      taskId,
      requestId: entry.approval.requestId,
      optionId: "once",
      commandId: randomUUID(),
    });
    await f.wait("completed", taskId);
    await t.waitFor(() => assert.equal(f.calls().length, 5 + i * 2), { timeout: 7000 });
    await f.wait("completed");
  }
  assert.ok(f.calls().every((a) => a === "mcp app ok"));
});

test("跨到同名的已信任项目，列表、搜索、阅读和等待共用许可，发送和派出各自核对位置", async (t) => {
  const f = await setup(t, (root) => {
    const project = projectNumber(join(root, "other", "project"));
    return [
      [],
      [
        app("list_projects"),
        app("list_tasks", { project: "project" }),
        app("read_task", { taskId: "elsewhere" }),
        app("list_tasks", { project }, 2),
        app("search_tasks", { project, text: "退货" }),
        app("read_task", { project, taskId: "elsewhere" }),
        app("wait_task", { project, taskId: "elsewhere" }),
        app("send_task", { project, taskId: "elsewhere", text: "查上月" }),
        app("launch_tasks", { project, tasks: [{ text: "汇总今日退货" }] }),
      ],
      [],
      [],
    ];
  });
  const other = join(realpathSync.native(f.root), "other", "project");
  mkdirSync(other, { recursive: true });
  await f.trust(other);
  await f.send({
    type: "create",
    projectDir: other,
    taskId: "elsewhere",
    agentId: "test",
    text: "退货",
    commandId: randomUUID(),
  });
  await f.wait("completed", "elsewhere");
  await f.create("看另一个项目，交代两件事");
  const card = await f.approve("task");
  assert.match(card.title, /让这个任务看「project」的对话/);
  assert.equal(card.command, other);
  const message = await f.approve(),
    launch = await f.approve();
  assert.ok(message.command?.includes(other) && launch.command?.includes(other));
  const r = await f.wait("completed");
  assert.equal(r.entries.filter((e) => e.kind === "approval").length, 3);
  const made = (await f.tasks()).find((task) => task.title === "汇总今日退货");
  assert.equal(made?.projectDir, other);
  assert.ok(made);
  await f.wait("completed", made.taskId);
  await f.wait("completed", "elsewhere");
  assert.ok(
    (await f.conversation("elsewhere")).entries.some(
      (e) => e.kind === "message" && e.text.includes("查上月"),
    ),
  );
  assert.deepEqual(f.calls(), [
    "mcp app ok",
    "mcp app denied",
    "mcp app denied",
    ...Array(7).fill("mcp app ok"),
  ]);
});
test("全部不问也先核对跨项目读取，撤信任即失效，重新信任须重新确认，拒绝不会循环提问", async (t) => {
  const f = await setup(t, (root) => {
    const project = projectNumber(join(root, "归档"));
    const read = app("list_tasks", { project });
    return [[read, read], [read], [read, app("search_tasks", { project, text: "用户" })]];
  });
  const other = join(realpathSync.native(f.root), "归档");
  mkdirSync(other);
  await f.trust(other);
  await f.create("看归档", "t", "all");
  await f.approve("task");
  await f.wait("completed");
  await f.send({ type: "untrust", projectDir: other, commandId: randomUUID() });
  const next = () =>
    f.send({ type: "send", taskId: "t", text: "再看一次", commandId: randomUUID() });
  await next();
  await f.wait("completed");
  await f.send({ type: "trust", projectDir: other, commandId: randomUUID() });
  await next();
  await f.approve("deny");
  const r = await f.wait("completed");
  assert.equal(r.entries.filter((e) => e.kind === "approval").length, 2);
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok", ...Array(3).fill("mcp app denied")]);
});

test("下载遇到模拟断网后同轮可再试，成功后即使换了请求编号也不能重做", async (t) => {
  const download = app("clone_project", {
    url: "https://example.invalid/orders.git",
    name: "新订单",
  });
  const f = await setup(t, [[download, download, download]]);
  let attempts = 0;
  f.services.project = async ({ parent, name }) => {
    if (++attempts === 1) throw new Error("offline");
    const projectDir = join(parent, name);
    mkdirSync(projectDir);
    return { projectDir };
  };
  await f.create("下载项目", "t", "all");
  const r = await f.wait("completed");
  assert.equal(attempts, 2);
  assert.deepEqual(f.calls(), ["mcp app denied", "mcp app ok", "mcp app ok"]);
  assert.ok(!r.entries.some((e) => e.kind === "message" && e.role === "assistant"));
});
test("交接已就绪的副本沿用发起任务权限，保留原任务，重送不多开", async (t) => {
  const request = app("handoff_copy", { taskId: "first", text: "继续整理副本" });
  const f = await setup(t, [[], [request, request], []]);
  await f.send({
    type: "create",
    taskId: "first",
    text: "准备副本",
    projectDir: f.projectDir,
    agentId: "test",
    commandId: randomUUID(),
    copy: {},
  });
  const source = (await f.wait("completed", "first")).task;
  await f.create("交接", "t", "all");
  await f.wait("completed");
  const list = await f.tasks();
  assert.equal(list.length, 3);
  const child = list.find((row) => row.title === "继续整理副本");
  assert.ok(child);
  assert.equal(child.permission, "all");
  assert.equal(child.workDir, source.workDir);
  assert.equal((await f.conversation("first")).task.permission, "ask");
  await f.wait("completed", child.taskId);
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok"]);
});

test("全部不问也要完整核对项目命令，同意只保存，保留未改项和原信任", async (t) => {
  const command = `printf '%s' ${"很长".repeat(2100)} 尾行`;
  const f = await setup(t, [
    [
      app("update_project", {
        displayName: "小林的商店",
        pinned: true,
        defaultActionId: "b",
        actions: [
          { actionId: "b", name: "检查", command },
          { name: "预览", command: "pnpm dev" },
        ],
      }),
      app("read_project"),
      app("update_project", { trusted: true }),
    ],
  ]);
  await f.send({
    type: "save_project",
    commandId: randomUUID(),
    projectDir: f.projectDir,
    actions: [
      { actionId: "a", name: "旧", command: "echo ok", openPreview: false },
      { actionId: "b", name: "测试", command: "pnpm test", openPreview: true },
    ],
  });
  await f.create("改常用操作", "t", "all");
  const card = await f.approve();
  assert.ok(card.command?.includes(command) && card.command.includes("pnpm dev"));
  assert.deepEqual(
    card.options.map((o) => o.optionId),
    ["once", "deny"],
  );
  await f.wait("completed");
  const p = await f.send({ type: "project", projectDir: f.projectDir });
  assert.ok(p.type === "project" && p.trusted && p.pinned);
  assert.equal(p.displayName, "小林的商店");
  assert.deepEqual(
    p.actions.map((a) => a.name),
    ["检查", "旧", "预览"],
  );
  assert.equal(p.actions[0]?.openPreview, true);
  assert.deepEqual(f.calls(), ["mcp app ok", "mcp app ok", "mcp app denied"]);
});
test("用户在核对期间另存项目操作，旧卡不覆盖", async (t) => {
  const f = await setup(t, [
    [app("update_project", { actions: [{ name: "检查", command: "pnpm test" }] })],
  ]);
  await f.create("保存操作");
  await f.wait("awaiting_approval");
  await f.send({
    type: "save_project",
    commandId: randomUUID(),
    projectDir: f.projectDir,
    actions: [{ actionId: "a", name: "用户", command: "pnpm run local", openPreview: false }],
  });
  await f.approve();
  await f.wait("completed");
  const p = await f.send({ type: "project", projectDir: f.projectDir });
  assert.ok(p.type === "project");
  assert.deepEqual(
    p.actions.map((a) => a.name),
    ["用户"],
  );
  assert.deepEqual(f.calls(), ["mcp app denied"]);
});

test("本轮只选已启用 AI 声明的模型和推理强度，收紧权限后不能改回去", async (t) => {
  const taskId = "t";
  const f = await setup(t, [
    [
      app("read_task", { taskId }),
      app("configure_task", { taskId, model: "other", permission: "ask" }),
      app("configure_task", {
        taskId,
        model: "default",
        reasoning: "high",
        permission: "ask",
        autoSettle: false,
      }),
      app("configure_task", { taskId, permission: "all" }),
      app("configure_task", { taskId, reasoning: "arbitrary" }),
      app("configure_task", { taskId, agentId: "unknown", model: "default" }),
    ],
  ]);
  await f.create("改设置", taskId, "all");
  const { task } = await f.wait("completed");
  assert.equal(task.permission, "ask");
  assert.equal(task.settings.model, "default");
  assert.equal(task.settings.effort, "high");
  assert.equal(task.neverSettle, true);
  assert.deepEqual(f.calls(), [
    "mcp app ok",
    "mcp app denied",
    "mcp app ok",
    ...Array(3).fill("mcp app denied"),
  ]);
});
test("改推理强度先问，拒绝后保留原设置", async (t) => {
  const f = await setup(t, [[app("configure_task", { taskId: "t", reasoning: "high" })]]);
  await f.create("试试高强度");
  const card = await f.approve("deny");
  assert.match(card.command ?? "", /推理强度.*high/);
  const { task } = await f.wait("completed");
  assert.equal(task.settings.effort, undefined);
  assert.deepEqual(f.calls(), ["mcp app denied"]);
});

test("项目核对中停用 AI 后不能继续改模型", async (t) => {
  const settings = AppSettings.parse({});
  const f = await setup(
    t,
    [[app("configure_task", { taskId: "t", model: "default", reasoning: "high" })]],
    () => settings,
  );
  await f.create("切换到高强度");
  await f.wait("awaiting_approval");
  settings.projectAllowedAgents = { [realpathSync.native(f.projectDir)]: [] };
  await f.approve();
  const { task } = await f.wait("completed");
  assert.equal(task.settings.effort, undefined);
  assert.deepEqual(f.calls(), ["mcp app denied"]);
});

test("即使当前任务允许所有操作，写工作流也要看完整中文步骤卡，重复调用只保存一次", async (t) => {
  const definition = {
    version: 1,
    agentId: "current",
    title: "订单早报",
    trigger: { kind: "schedule", cadence: { kind: "daily", time: "09:00" } },
    steps: [
      { id: "check", kind: "ai", title: "汇总", prompt: "核对昨天的订单" },
      { id: "ask", kind: "ask", title: "等我确认", question: "可以交付吗？" },
      { id: "print", kind: "command", title: "输出", command: "echo done" },
    ],
  };
  const f = await setup(t, [[app("write_flow", { definition }, 2), app("list_flows")]]);
  const flows = createFlows({
    file: join(f.root, "flows.sqlite"),
    engine: f.engine,
    clock: systemClock,
    trusted: async (dir) => dir === realpathSync.native(f.projectDir),
    exclusive: f.engine.git.exclusive,
  });
  f.cleanup.defer(() => flows.close());
  f.services.flows = flows.handlers;
  await f.create("每天早上汇总订单", "t", "all");
  await f.wait("awaiting_approval");
  assert.equal((await flows.handlers.list({})).flows.length, 0);
  const card = await f.approve();
  assert.match(
    card.command ?? "",
    /每天 09:00.*每次都问.*1\. 汇总.*核对昨天的订单.*2\. 等我确认.*3\. 输出.*echo done/s,
  );
  assert.doesNotMatch(card.command ?? "", /"steps"|"kind"/);
  await f.wait("completed");
  const list = await flows.handlers.list({});
  assert.equal(list.flows.length, 1);
  assert.equal(list.flows[0]?.definition.agentId, "test");
  assert.equal(list.flows[0]?.definition.permission, "ask");
  assert.deepEqual(f.calls(), Array(3).fill("mcp app ok"));
});

test("多台电脑：本机同意绑定到设备，重复派单只做一次，搬家止于提议", async (t) => {
  const hostId = randomUUID(),
    deviceId = randomUUID();
  const f = await setup(t, [
    [
      app("list_computers"),
      app("computer_projects", { hostId }),
      app("dispatch_task", { hostId, projectId: "work", agentId: "test", text: "处理订单" }, 2),
      app("computer_progress", { hostId }),
      app("propose_move", { hostId }),
    ],
  ]);
  let count = 0;
  const peer = {
    hostId,
    traceId: randomUUID(),
    status: "online" as const,
    name: "台式机",
    icon: "desktop" as const,
    pinned: false,
    routes: [{ origin: "http://127.0.0.1:3999" }],
    temporary: false,
    features: ["capacity", "transfer"],
    tasks: [],
    grant: {
      deviceId,
      revision: 1,
      name: "笔记本",
      pairedAt: 1,
      lastUsed: 1,
      kind: "computer" as const,
      permissions: ["progress" as const, "compose" as const, "transfer" as const],
    },
  };
  f.services.computers = {
    async overview() {
      return { controller: false, nextController: false, computers: [peer] };
    },
    async refresh() {
      return peer;
    },
    async visit({ hostId: id, call }) {
      assert.equal(id, hostId);
      if (call.type === "projects")
        return {
          type: "projects",
          projects: [
            {
              name: "订单",
              projectId: "work",
              agents: [{ agentId: "test", name: "本机测试", auto: false }],
            },
          ],
        };
      assert.equal(call.type, "create");
      assert.equal(call.permission, "ask");
      assert.equal(call.copy, true);
      count++;
      return {
        type: "receipt",
        commandId: call.commandId,
        status: "accepted",
        taskId: "other",
        turnId: "remote-turn",
      };
    },
  };
  await f.create("查看并派单");
  for (let i = 0; i < 5; i++) {
    const card = await f.approve();
    assert.ok(card.desktopOnly);
    if (i === 2) {
      assert.match(card.title, /台式机/);
      assert.match(card.command ?? "", /处理订单/);
    }
  }
  const { task } = await f.wait("completed");
  assert.equal(count, 1);
  assert.equal(task.moveProposal?.hostId, hostId);
  assert.equal(task.peerJobs?.length, 1);
  assert.equal(task.peerJobs[0]?.turnId, "remote-turn");
  assert.equal(task.transfer, undefined);
  assert.deepEqual(f.calls(), Array(6).fill("mcp app ok"));
});
