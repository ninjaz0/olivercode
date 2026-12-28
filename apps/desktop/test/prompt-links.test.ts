import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { cleanPrompt, parsePrompt, promptUrl } from "@olivercode/contracts";
import { promptInbox, windowsPrompts } from "../src/prompt-links.ts";

test("本机提问链接只读文字、建议模型和任务编号，保留缩进、换行、表情", () => {
  const input = {
    text: "先读\r\n\t两行 👩‍💻 与 + # & %\u200b\u202e\x01",
    model: "AI & A",
    taskId: "原会话",
  };
  const valid = promptUrl(input);
  assert.deepEqual(
    parsePrompt(`${valid}&send=1&projectDir=abc&trust=true&permission=all&attachments=hidden`),
    { ...input, text: "先读\n\t两行 👩‍💻 与 + # & %" },
  );
  assert.equal(cleanPrompt("中\u2066文\u2069🤝"), "中文🤝");
  assert.equal(
    parsePrompt("olivercode://prompt?text=hi&taskId=abc%E2%80%AEdef")?.taskId,
    undefined,
  );
  assert.equal(parsePrompt("olivercode://prompt?text=hi&model=abc%00def")?.model, undefined);
  for (const value of [
    "https://prompt?text=a",
    "olivercode://app?text=a",
    "olivercode://prompt/other?text=a",
    "olivercode://prompt?text=a&text=b",
    "olivercode://prompt?text=%00",
    "olivercode://u@prompt?text=a",
    `olivercode://prompt?text=${"a".repeat(4097)}`,
  ])
    assert.equal(parsePrompt(value), undefined);
  assert.throws(() => promptUrl({ text: "汉".repeat(4097) }), /invalid_prompt/);
});
test("主进程处理冷启动、open-url 和 second-instance，窗口确认前不丢内容", () => {
  const app = new EventEmitter();
  const queue = promptInbox();
  const make = (text: string) => promptUrl({ text });
  let notifications = 0,
    prevented = 0;
  queue.listen(app, ["--test", make("冷启动")], () => notifications++);
  const head = queue.read().item;
  assert.equal(head && "prompt" in head && head.prompt.text, "冷启动");
  app.emit(
    "open-url",
    {
      preventDefault() {
        prevented++;
      },
    },
    make("Mac"),
  );
  app.emit("second-instance", {}, ["program", "--", make("Windows")]);
  app.emit("second-instance", {}, ["program", "--", "file:///other"]);
  assert.equal(notifications, 2);
  assert.equal(prevented, 1);
  assert.equal(queue.read("过期回执").item?.id, head?.id);
  const next = queue.read(head?.id).item;
  assert.equal(next && "prompt" in next && next.prompt.text, "Mac");
  assert.equal(queue.read(head?.id).item?.id, next?.id);
  const last = queue.read(next?.id).item;
  assert.equal(last && "prompt" in last && last.prompt.text, "Windows");
  assert.equal(queue.read(last?.id).item, null);
});
test("Windows 登记仅限打包版主动启用，关闭时不删除已改由另一份应用打开的协议", () => {
  let registered: string | undefined,
    changes = 0;
  const app = {
    isDefaultProtocolClient: (_: string, path: string) => registered === path,
    setAsDefaultProtocolClient: (_: string, path: string) => {
      changes++;
      registered = path;
      return true;
    },
    removeAsDefaultProtocolClient: () => {
      changes++;
      registered = undefined;
      return true;
    },
  };
  assert.equal(windowsPrompts(app, "darwin", true, "a"), undefined);
  assert.equal(windowsPrompts(app, "win32", false, "a"), undefined);
  const feature = windowsPrompts(app, "win32", true, "a");
  assert.ok(feature);
  assert.equal(feature.active(), false);
  assert.equal(changes, 0);
  feature.change(true);
  feature.change(true);
  assert.equal(registered, "a");
  feature.change(false);
  assert.equal(registered, undefined);
  feature.change(true);
  registered = "b";
  feature.change(false);
  assert.equal(changes, 3);
  assert.equal(registered, "b");
});

import { parseTaskUrl, taskUrl } from "@olivercode/contracts";

test("任务直达链接只导航，不改变草稿或附加命令", () => {
  const app = new EventEmitter(),
    queue = promptInbox(),
    seen: string[] = [];
  const id = "一个任务?+#";
  queue.listen(
    app,
    [taskUrl(id)],
    () => assert.fail(),
    (taskId) => seen.push(taskId),
  );
  assert.deepEqual(seen, [id]);
  assert.equal(parseTaskUrl(taskUrl(id)), id);
  for (const invalid of ["&send=1", "&id=x", "#cmd"])
    assert.equal(parseTaskUrl(taskUrl(id) + invalid), undefined);
  assert.equal(queue.read().item, null);
});
