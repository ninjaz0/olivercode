/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings, ConfigOption, DraftBody, type EnginePort } from "@olivercode/contracts";
import { createMockClient } from "../mock/client.ts";
import { droppedPart } from "./attachments.ts";
import { attachment, copyChoice, DraftStore, draftFor, message } from "./draft.ts";
import { choices, isComposing, triggerAt, validSettings } from "./model.ts";

test("不同任务、不同窗口的草稿互不覆盖，暂放和改队列保留选区与附件", () => {
  const client = createMockClient();
  const one = draftFor(client, "a");
  one.insert("原来的内容");
  one.add(attachment({ type: "image", mimeType: "image/png", data: "YQ==" }));
  one.patch({ start: 1, end: 4, direction: "backward", scroll: 21 });
  const original = one.get();
  draftFor(client, "b").insert("别的任务");
  assert.equal(draftFor(createMockClient(), "a").get().text, "");
  assert.equal(draftFor(client, "a").get(), original);
  one.stash();
  assert.equal(one.get().parts.length, 0);
  one.restore();
  assert.deepEqual(one.get(), original);
  one.edit({
    queueId: "q",
    taskId: "a",
    when: "next_step",
    text: "排队",
    paused: false,
    at: 1,
    attachments: [{ type: "file", path: "子目录/文件" }],
  });
  assert.deepEqual(message(one.get()), {
    text: "排队",
    attachments: [{ type: "file", path: "子目录/文件" }],
  });
  one.insert("的新内容");
  one.sent(one.get());
  assert.deepEqual(one.get(), { ...original, editing: undefined });
});
test("慢回执不能清掉新文字或附件，重来不丢旧草稿", () => {
  const d = new DraftStore();
  d.insert("先发这一句");
  const before = d.get();
  d.insert("，等一等");
  d.sent(before);
  assert.equal(d.get().text, "先发这一句，等一等");
  const pending = d.get();
  d.add(attachment({ type: "file", path: "D:\\图.png" }));
  d.sent(pending);
  assert.equal(d.get().parts.length, 1);
  d.replace("重来");
  assert.equal(d.get().text, "重来");
  d.restore();
  assert.equal(d.get().parts.length, 1);
  assert.equal(d.get().text, "先发这一句，等一等");
});
test("只认光标前独立的 @ 或开头的 /，选字回车走输入法", () => {
  assert.deepEqual(triggerAt("参考 @价目 继续", 6), { symbol: "@", from: 3, to: 6, query: "价目" });
  assert.equal(triggerAt("a@b", 3), undefined);
  assert.deepEqual(triggerAt("使用 $总结", 6), { symbol: "$", from: 3, to: 6, query: "总结" });
  assert.deepEqual(triggerAt(":总结", 3), { symbol: ":", from: 0, to: 3, query: "总结" });
  assert.equal(triggerAt("14:25", 5), undefined);
  assert.equal(triggerAt("D:/目录", 5), undefined);
  assert.deepEqual(triggerAt("/填表", 3), { symbol: "/", from: 0, to: 3, query: "填表" });
  assert.ok(isComposing({ keyCode: 229, isComposing: false }));
  assert.ok(isComposing({ keyCode: 13, isComposing: true }));
  assert.ok(!isComposing({ keyCode: 13, isComposing: false }));
});
test("只提交转接器给的分组值和布尔设置", () => {
  const select = ConfigOption.parse({
    type: "select",
    id: "effort",
    category: "thought_level",
    name: "思考",
    currentValue: "a",
    options: [{ group: "g", name: "组", options: [{ value: "a", name: "低" }] }],
  });
  const flag = ConfigOption.parse({
    type: "boolean",
    id: "flag",
    currentValue: true,
    name: "快速",
  });
  assert.ok(select.type === "select");
  assert.deepEqual(choices(select), [{ group: "组", name: "低", value: "a" }]);
  assert.deepEqual(validSettings([select, flag], { flag: false, effort: "a", model: "test" }), {
    flag: false,
    effort: "a",
  });
  assert.deepEqual(validSettings([select, flag], { flag: "no", effort: "high" }), {});
});

test("拖入的原始文件、图片、文件夹交给桌面桥，优先保留绝对路径", async () => {
  for (const path of ["D:\\文档\\合同.txt", "\\\\server\\共享\\图库", "/文稿/照片.jpg"]) {
    const file = new File([], path.split(/[\\/]/).at(-1) ?? "", {
      type: path.endsWith("jpg") ? "image/jpeg" : "",
    });
    const part = await droppedPart(
      file,
      {
        async pathForFile(original) {
          assert.equal(original, file);
          return path;
        },
      },
      true,
    );
    assert.ok(part && "file" in part);
    assert.deepEqual(part.file, { type: "file", path });
  }
});
test("浏览器拖入的非图片和文件夹无路径时不把文件名当路径", async () => {
  const file = new File([], "文件夹");
  assert.equal(await droppedPart(file, {}, false), undefined);
  assert.equal(await droppedPart(file, { pathForFile: async () => file.name }, false), undefined);
  assert.equal(
    await droppedPart(
      file,
      {
        pathForFile: async () => {
          throw new Error("no path");
        },
      },
      false,
    ),
    undefined,
  );
});
test("从指挥台改方案时，等对话输入框挂载后只聚焦一次", () => {
  const draft = new DraftStore();
  let focused = 0;
  const focus = () => {
    focused++;
  };
  draft.requestFocus(true);
  draft.connect(focus)();
  assert.equal(focused, 1);
  draft.connect(focus)();
  assert.equal(focused, 1);
});

test("输入合并一次写入，两窗冲突保留各自文字，不会用旧稿盖过新稿", async () => {
  const c = createMockClient();
  const a = new DraftStore(c, "one"),
    b = new DraftStore(c, "one");
  await Promise.all([a.ready, b.ready]);
  for (let i = 0; i < 100; i++) a.insert("字");
  a.add(attachment({ type: "image", mimeType: "image/png", data: "YQ==" }));
  a.stash();
  a.insert("正文");
  assert.equal(await a.flush(), true);
  const saved = await c.engine.request({ type: "draft", taskId: "one", key: "main" });
  assert.ok(saved.type === "draft" && saved.revision === 1);
  b.insert("另一个窗口");
  assert.equal(await b.flush(), false);
  assert.ok(b.failed);
  assert.equal(b.get().text, "另一个窗口");
  const d = new DraftStore(c, "one");
  await d.ready;
  assert.equal(d.get().text, "正文");
  d.restore();
  assert.equal(d.get().text.length, 100);
  assert.equal(message(d.get()).attachments.length, 1);
});

test("Alt 临时反转时不意外打断，不支持插话就等一轮", async () => {
  const { intention } = await import("./delivery.ts");
  assert.equal(intention("next_step", true, true), "next_turn");
  assert.equal(intention("next_turn", true, true), "next_step");
  assert.equal(intention("now", false, true), "interrupt");
  assert.equal(intention("now", true, true), "next_turn");
  assert.equal(intention("next_step", false, false), "next_turn");
});

test("撤销丢弃时保留随后输入的新文字，把旧稿放回暂存", async () => {
  const d = new DraftStore();
  d.insert("原稿");
  const undo = d.discard();
  assert.ok(undo);
  d.insert("新稿");
  await undo();
  assert.equal(d.get().text, "新稿");
  d.restore();
  assert.equal(d.get().text, "原稿");
});
test("发送冲突保留未发的正文和光标，已入库才清除，重读后仍为空", async () => {
  const client = createMockClient();
  const draft = new DraftStore(client, "one");
  await draft.ready;
  draft.insert("留下这一句");
  draft.patch({ start: 1, end: 3, direction: "backward" });
  await draft.flush();
  const { issue } = await import("./model.ts");
  const original = draft.get();
  await assert.rejects(async () => {
    await issue(
      {
        subscribe: () => () => {},
        request: async () => ({ type: "receipt", commandId: "c", status: "conflict" }),
      },
      { type: "send", taskId: "one", text: original.text },
      "c",
    );
    draft.sent(original);
  }, /changed/);
  const read = new DraftStore(client, "one");
  await read.ready;
  assert.deepEqual(
    [read.get().text, read.get().start, read.get().end, read.get().direction],
    ["留下这一句", 1, 3, "backward"],
  );
  read.sent(read.get());
  assert.equal(await read.flush(), true);
  const cleared = new DraftStore(client, "one");
  await cleared.ready;
  assert.equal(cleared.get().text, "");
});

test("退出等待尚在处理的图片和后续写入，写盘失败保留原稿并保持退出保护", async () => {
  const { prepare, flushDrafts, pendingDrafts } = await import("./save.ts");
  const client = createMockClient();
  const draft = new DraftStore(client, "one");
  await draft.ready;
  const image = Promise.withResolvers<void>();
  void prepare(
    client.engine,
    image.promise.then(() =>
      draft.add(attachment({ type: "image", mimeType: "image/png", data: "YQ==" })),
    ),
  );
  const saving = flushDrafts(client.engine);
  assert.equal(pendingDrafts(client.engine), true);
  image.resolve();
  assert.equal(await saving, true);
  assert.equal(pendingDrafts(client.engine), false);
  const read = new DraftStore(client, "one");
  await read.ready;
  assert.equal(read.get().parts.length, 1);
  const request = client.engine.request.bind(client.engine);
  client.engine.request = async (cmd) => {
    if (cmd.type === "draft" && cmd.write) throw new Error("disk_full");
    return request(cmd);
  };
  read.insert("保留我");
  assert.equal(await flushDrafts(client.engine), false);
  assert.equal(read.failed, true);
  assert.equal(read.get().text, "保留我");
  assert.equal(pendingDrafts(client.engine), true);
  client.engine.request = request;
  assert.equal(await flushDrafts(client.engine), true);
  assert.equal(pendingDrafts(client.engine), false);
  assert.equal(read.failed, false);
});

test("从磁盘还原文字和选区，保存时去掉临时菜单和仅本次允许执行的准备命令", async () => {
  const client = createMockClient();
  const d = new DraftStore(client, "done");
  await d.ready;
  d.patch({
    text: "重新打开",
    start: 1,
    end: 3,
    direction: "backward",
    startMenu: "place",
    setup: { dir: "项目", planId: "一次", command: "示例" },
  });
  assert.equal(await d.flush(), true);
  const restored = new DraftStore(client, "done");
  await restored.ready;
  const saved = restored.get();
  assert.equal(saved.text, "重新打开");
  assert.deepEqual([saved.start, saved.end, saved.direction], [1, 3, "backward"]);
  assert.equal(saved.startMenu, undefined);
  assert.equal(saved.setup, undefined);
});

test("新任务草稿保存文件夹与已有副本选择，切换文件夹按各自的默认位置", async () => {
  const client = createMockClient();
  const d = new DraftStore(client);
  await d.ready;
  const dir = "项目一";
  const existingCopy = { dir, taskId: "source" };
  const copies = AppSettings.parse({
    copies: { place: "folder", projects: { 项目二: { place: "copy" } } },
  }).copies;
  d.patch({ text: "开始", placeDir: dir, place: "folder", existingCopy });
  assert.equal(await d.flush(), true);
  const result = await client.engine.request({ type: "draft", key: "main" });
  assert.equal(result.type, "draft");
  const body = DraftBody.parse(result.body);
  assert.equal(body.kind, "composer");
  assert.deepEqual(body.existingCopy, existingCopy);
  assert.equal(body.placeDir, dir);
  const loaded = new DraftStore(client);
  await loaded.ready;
  assert.equal(copyChoice(loaded.get(), dir, copies).fromTaskId, "source");
  assert.equal(copyChoice(loaded.get(), "项目二", copies).separate, true);
  assert.equal(copyChoice(loaded.get(), "项目三", copies).separate, false);
  loaded.sent(loaded.get());
  assert.equal(loaded.get().existingCopy, undefined);
  assert.equal(loaded.get().placeDir, undefined);
  await loaded.flush();
});

for (const action of [
  "切任务",
  "换文件夹",
  "丢弃",
  "清空文字",
  "暂放",
  "编辑排队消息",
  "发送",
] as const)
  test(`${action}时只取消当前草稿的提前准备，旧清理回调不影响新一份`, async () => {
    const cancelled: string[] = [];
    const engine: EnginePort = {
      subscribe: () => () => {},
      async request(c) {
        assert.ok(c.type === "prepare_copy" || c.type === "cancel_prepare_copy");
        if (c.type === "cancel_prepare_copy") cancelled.push(c.draftId);
        return { type: "receipt", commandId: c.commandId, status: "done" };
      },
    };
    const draft = new DraftStore();
    const disconnect = draft.connect(() => {});
    draft.insert("草稿");
    const request = draft.prepareCopy(engine, "甲");
    await request.ready;
    const id = draft.preparedFor("甲");
    assert.ok(id);
    assert.equal(draft.preparedFor("乙"), undefined);
    switch (action) {
      case "切任务":
        disconnect();
        break;
      case "换文件夹":
        draft.leaveFolder("甲");
        break;
      case "丢弃":
        draft.discard();
        break;
      case "清空文字":
        draft.patch({ text: " " });
        break;
      case "暂放":
        draft.stash();
        break;
      case "编辑排队消息":
        draft.edit({
          queueId: "q",
          taskId: "t",
          when: "next_turn",
          paused: false,
          at: 1,
          text: "排队",
        });
        break;
      case "发送":
        draft.sent(draft.get());
        break;
    }
    assert.equal(draft.preparedFor("甲"), undefined);
    assert.deepEqual(cancelled, [id]);
    const next = draft.prepareCopy(engine, "甲");
    await next.ready;
    request.cancel();
    assert.ok(draft.preparedFor("甲") && draft.preparedFor("甲") !== id);
    assert.deepEqual(cancelled, [id]);
    next.cancel();
  });
