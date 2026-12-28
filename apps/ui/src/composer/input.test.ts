/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { Command, type EnginePort } from "@olivercode/contracts";
import { attachment, DraftStore, linkText, marker, message } from "./draft.ts";
import { continueLine, formatText } from "./format.ts";
import { launchBatch, participant, variant } from "./launch.ts";
import { pasted } from "./limits.ts";

test("同一 AI 两个模型各起一份，失败的可以单独重试，旧草稿也能识别", async () => {
  const requested: string[] = [];
  const engine: EnginePort = {
    subscribe: () => () => {},
    async request(input) {
      const c = Command.parse(input);
      assert.equal(c.type, "create");
      assert.equal(c.agentId, "a");
      requested.push(c.modelId ?? "");
      return {
        type: "receipt",
        commandId: c.commandId,
        status: c.modelId === "二" ? "failed" : "accepted",
      };
    },
  };
  const ids = [variant("a", "一"), variant("a", "二")];
  const result = await launchBatch(engine, [...ids, ...ids], {
    projectDir: "/work",
    permission: "ask",
    text: "检查",
  });
  assert.deepEqual(requested, ["一", "二"]);
  assert.equal(result.started.length, 1);
  assert.deepEqual(result.failed, [ids[1]]);
  assert.deepEqual(participant("旧的"), { agentId: "旧的" });
});

test("暂存一百份后保留手上的草稿，还能交换和单独删除", () => {
  const d = new DraftStore();
  for (let i = 0; i < 100; i++) {
    d.insert(String(i));
    d.stash();
  }
  d.insert("手上");
  assert.equal(d.stash(), false);
  const row = d.get().stack[19];
  assert.ok(row);
  d.restore(row);
  assert.equal(d.get().text, "19");
  assert.equal(d.get().stack.length, 100);
  assert.equal(d.get().stack.at(-1)?.text, "手上");
  const next = d.get().stack[0];
  assert.ok(next);
  d.removeStash(next);
  assert.equal(d.get().text, "19");
  assert.equal(d.get().stack.length, 99);
});

test("向后选中文字，附件在光标处插入，删标记移除附件，提问链接不夹带路径、标记或文件", () => {
  const d = new DraftStore();
  d.insert("甲乙丙");
  d.patch({ start: 1, end: 3, direction: "backward" });
  d.attach(attachment({ type: "file", path: "/some/place" }), pasted("文字"));
  const [a, b] = d.get().parts;
  assert.ok(a && b);
  assert.equal(d.get().text, `甲${marker(a)}${marker(b)}乙丙`);
  d.add({ id: "project.1", label: "别的项目", reference: "/private/folder" });
  assert.equal(linkText(d.get()), "甲乙丙");
  d.patch({ text: d.get().text.replace(marker(a) ?? "", "") });
  assert.equal(message(d.get()).attachments.length, 1);
  d.remove(b, true);
  assert.equal(d.get().text, "甲文字乙丙");
  assert.equal(message(d.get()).attachments.length, 0);
});

test("原文选区可加粗再取消，数字列表进退层级，代码缩进和退出不会多留一对围栏", () => {
  assert.deepEqual(formatText("甲乙丙", 1, 2, "bold"), {
    from: 1,
    to: 2,
    value: "**乙**",
    start: 3,
    end: 4,
  });
  assert.deepEqual(formatText("甲**乙**丙", 3, 4, "bold"), {
    from: 1,
    to: 6,
    value: "乙",
    start: 1,
    end: 2,
  });
  const edit = (s: string, key = "Enter", shift = false) =>
    continueLine(s, s.length, s.length, key, shift);
  assert.equal(edit("  9. 这一项")?.value, "\n  10. ");
  assert.equal(edit("  - ", "Tab", true)?.to, 2);
  assert.equal(edit("  - 内容", "Tab")?.value, "  ");
  assert.equal(edit("普通正文"), undefined);
  assert.equal(edit("~~~js\n    return")?.value, "\n    ");
  assert.deepEqual(continueLine("~~~\n\n~~~\n", 4, 4, "Enter", true), {
    from: 4,
    to: 9,
    value: "~~~\n",
  });
});
