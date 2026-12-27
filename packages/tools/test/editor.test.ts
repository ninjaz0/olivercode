import assert from "node:assert/strict";
import { test } from "node:test";
import { Blank, fillPrompts, type Request, Tool, ToolManifest } from "@olivercode/contracts";
import { currentRoute, go } from "../../../apps/ui/src/app/route.ts";
import { startTool } from "../../../apps/ui/src/pages/tools/actions.ts";
import {
  changePrompts,
  draftError,
  draftOf,
  previewPrompts,
  saveInput,
  setType,
} from "../../../apps/ui/src/pages/tools/model.ts";
import { openAsTool, taskForRoute } from "../../../apps/ui/src/pages/tools/openAsTool.ts";

const tool = Tool.parse({
  toolId: "sample",
  source: "mine",
  pinned: true,
  updatedAt: 0,
  uses: 0,
  files: [{ path: "说明.md", size: 3, runnable: false }],
  manifest: {
    version: 1,
    name: "整理",
    category: "office",
    prompts: ["{文件} 归档到 {分类}\r\n{说明}", "再看 {分类}"],
    blanks: [
      { name: "文件", type: "file" },
      { name: "分类", type: "pick", options: ["月", "年"], value: "月" },
      { name: "说明", type: "switch", value: "true", sentence: "保留原件。" },
    ],
  },
});
test("editing keeps the type, choices, default, and preview input through an empty rename", () => {
  const original = draftOf(tool);
  original.values = { 分类: "年", 文件: "私有文件", 说明: false };
  assert.doesNotMatch(original.manifest.prompts[0] ?? "", /\r/);
  const partial = changePrompts(original, ["{文件} 归档到 {}", "{说明}"]);
  assert.deepEqual(
    partial.manifest.blanks.map((b) => b.name),
    ["文件", "说明"],
  );
  const final = changePrompts(partial, ["{文件} 归档到 {时间}", "{说明} 再看 {时间}"]);
  assert.deepEqual(final.manifest.blanks[1], { ...tool.manifest.blanks[1], name: "时间" });
  assert.deepEqual(final.values, { 时间: "年", 文件: "私有文件", 说明: false });
  const sent = previewPrompts(final.manifest, final.values);
  assert.equal(sent.text, "第 1 步：私有文件 归档到 年\n\n第 2 步：再看 年");
  assert.equal(
    sent.text,
    fillPrompts(ToolManifest.parse(saveInput(final).manifest), final.values).text,
  );
  assert.ok(!JSON.stringify(saveInput(final)).includes("私有文件"));
  const after = changePrompts(final, ["{时间} 与 {说明}"]);
  assert.deepEqual(
    after.manifest.blanks.map((b) => b.type),
    ["pick", "switch"],
  );
  assert.deepEqual(after.values, { 时间: "年", 说明: false });
});

test("new typed blanks, empty choices, excessive names and excessive expansions", () => {
  const first = draftOf();
  const pick = setType(Blank.parse({ name: "选项", type: "text" }), "pick");
  const next = changePrompts(first, ["{选项}"], pick);
  assert.equal(draftError(next), undefined);
  assert.equal(next.manifest.blanks[0]?.type, "pick");
  next.manifest.blanks[0] = { ...pick, options: ["任选", ""] };
  assert.ok(draftError(next));
  assert.ok(
    draftError(changePrompts(first, [Array.from({ length: 41 }, (_, i) => `{${i}}`).join("")])),
  );
  const repeated = changePrompts(first, ["{标题}".repeat(3000)]);
  assert.ok(previewPrompts(repeated.manifest, { 标题: "x".repeat(1000) }).error);
});

test("opening a completed task produces an editable draft without copying attachments", () => {
  openAsTool({
    title: "周报",
    text: "把 {周报文件} 翻成英文",
    agentId: "claude",
    permission: "ask",
  });
  const route = currentRoute();
  assert.deepEqual(route, { page: "tools" });
  const draft = draftOf(undefined, taskForRoute(route));
  assert.equal(draft.manifest.name, "周报");
  assert.equal(draft.manifest.blanks[0]?.name, "周报文件");
  assert.equal(draft.manifest.defaults.agentId, "claude");
  assert.deepEqual(draft.additions, []);
  assert.equal(draft.dirty, true);
  go({ page: "tools" });
  assert.equal(taskForRoute(currentRoute()), undefined);
});

test("trust, prepare and create hand the same preview, files and seed to a fake engine", async () => {
  const calls: (Request["type"] | "prepare")[] = [];
  const values = { 文件: "选择的文件" };
  const expected = fillPrompts(tool.manifest, values);
  const input = { tool, values, projectDir: "项目", agentId: "claude", permission: "ask" as const };
  let failTrust = false;
  let mismatch = false;
  const client: Parameters<typeof startTool>[0] = {
    tools: {
      prepare: async (params) => {
        calls.push("prepare");
        assert.deepEqual(params, { toolId: tool.toolId, values });
        return { ...expected, text: mismatch ? "已变更" : expected.text, seedId: "seed" };
      },
    },
    engine: {
      request: async (command) => {
        calls.push(command.type);
        if (command.type !== "trust" && command.type !== "create") throw Error("unexpected");
        if (command.type === "create") {
          assert.equal(command.seedId, "seed");
          assert.equal(command.text, expected.text);
          assert.deepEqual(command.attachments, [{ type: "file", path: values.文件 }]);
          assert.equal(command.permission, "ask");
          assert.equal(command.projectDir, input.projectDir);
        }
        return {
          type: "receipt",
          commandId: command.commandId,
          status: failTrust ? "failed" : "done",
        };
      },
      subscribe: () => () => {},
    },
    shell: {
      openFile: async () => {
        throw Error("unexpected");
      },
    },
  };
  go({ page: "tools" });
  failTrust = true;
  assert.equal(await startTool(client, input, true, assert.fail), false);
  assert.deepEqual(calls.splice(0), ["trust"]);
  failTrust = false;
  mismatch = true;
  assert.equal(await startTool(client, input, false, assert.fail), false);
  assert.deepEqual(calls.splice(0), ["prepare"]);
  assert.equal(currentRoute().page, "tools");
  mismatch = false;
  assert.ok(await startTool(client, input, true, assert.fail));
  assert.deepEqual(calls, ["trust", "prepare", "create"]);
  assert.equal(currentRoute().page, "task");
});
