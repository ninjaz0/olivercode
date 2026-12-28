import assert from "node:assert/strict";
import test from "node:test";
import type { Task } from "@olivercode/contracts";
import { appendConclusion, summarize } from "../pages/task/conclusion.ts";
import { DraftStore } from "./draft.ts";
import { goalAction, localCommand } from "./local.ts";

test("只在开头处理完整的内置命令，目标子命令不当正文", () => {
  assert.deepEqual(localCommand("/SECRET 不能进入正文"), { action: "secret", rest: "" });
  assert.equal(localCommand("/secretary"), undefined);
  for (const command of ["/btw", "/side", "/SIDE"]) {
    assert.deepEqual(localCommand(`${command} 为什么`), { action: "side", rest: "为什么" });
  }
  for (const word of ["goal", "pause", "resume", "clear", "plan", "fork", "context"]) {
    assert.equal(
      localCommand(["pause", "resume", "clear"].includes(word) ? `/goal ${word}` : `/${word}`)
        ?.action,
      word,
    );
  }
  for (const value of ["/sidecar", "/goal 我的目标", "说 /fork", "/goal pause later"])
    assert.equal(localCommand(value), undefined);
  assert.deepEqual(goalAction({ taskId: "a" } as Task, "clear"), {
    taskId: "a",
    type: "set_goal",
    goal: null,
  });
});
test("只在原草稿末尾添加短结论，不替换原选区、不发消息，长文保留首尾", () => {
  const draft = new DraftStore();
  draft.insert("原有内容");
  draft.patch({ start: 0, end: 4 });
  appendConclusion(draft, "第一句。\n**做完**。");
  assert.match(draft.get().text, /^原有内容\n\n.*\n第一句。 做完。$/);
  const long = summarize(`开始${"中".repeat(3000)}结论`);
  assert.ok(long.length <= 640 && long.startsWith("开始") && long.endsWith("结论"));
});
