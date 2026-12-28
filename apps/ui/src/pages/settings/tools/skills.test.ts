/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { draftFor } from "../../../composer/draft.ts";
import { createMockClient } from "../../../mock/client.ts";
import { insertSkill, matchingSkills } from "./skills.ts";

test("技能展开只替换标记，不发话，不覆盖用户刚输入的文字", async () => {
  const draft = draftFor(createMockClient(), "steps");
  draft.insert("请 $读 之后");
  draft.patch({ start: 4, end: 4 });
  const call = () =>
    insertSkill(
      draft,
      2,
      4,
      async () => "整理内容",
      () => true,
    );
  const pending = call();
  draft.insert("更多");
  await assert.rejects(pending);
  assert.equal(draft.get().text, "请 $读更多 之后");
  await assert.rejects(
    insertSkill(
      draft,
      2,
      4,
      async () => "旧版本",
      () => false,
    ),
  );
  assert.equal(draft.get().text, "请 $读更多 之后");
  await call();
  assert.equal(draft.get().text, "请 整理内容更多 之后");
});
test("精确匹配、来源优先级和名称开关适用于斜线菜单和技能菜单", async () => {
  const api = createMockClient().connect;
  const list = await api.skills({ menuOnly: true });
  assert.equal(matchingSkills(list, "skill:读").at(0)?.name, "读 PDF");
  await api.change({ target: { kind: "skill", name: "读 PDF" }, context: {}, choice: "off" });
  assert.equal(matchingSkills(await api.skills({}), "pdf").length, 0);
  await api.preferences({ menu: false, priority: "plugin", scanHome: false });
  assert.deepEqual(await api.skills({ menuOnly: true }), []);
  assert.ok((await api.skills({})).length);
});
