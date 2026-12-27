/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { ConfigOption } from "@olivercode/contracts";
import { createMockClient } from "../mock/client.ts";
import { attachment, DraftStore, draftFor, message } from "./draft.ts";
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
