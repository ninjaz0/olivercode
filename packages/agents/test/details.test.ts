import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk/unstable";
import { mergeTool, requiresReview } from "../src/details.ts";

const locations = [{ path: "目录/a" }];
const content = [{ type: "diff" as const, path: "目录/a", oldText: "old", newText: "new" }];
function missing(kind: ToolKind | undefined, patch: Partial<ToolCallUpdate> = {}) {
  return mergeTool({ toolCallId: "one", kind, ...patch }).detailsMissing;
}

test("permission detail requirements follow the merged kind", () => {
  const staged = mergeTool({ toolCallId: "one", kind: "execute", locations });
  assert.equal(staged.detailsMissing, true);
  assert.equal(mergeTool({ toolCallId: "one", title: "" }, staged).detailsMissing, true);
  assert.equal(
    mergeTool({ toolCallId: "one", rawInput: { command: "check" } }, staged).detailsMissing,
    false,
  );
  assert.equal(missing("execute", { content }), true);
  assert.equal(missing("edit", { locations }), true);
  assert.equal(missing("edit", { content }), false);
  for (const kind of ["delete", "move", "read", "other", undefined] as const) {
    assert.equal(missing(kind), true);
    assert.equal(missing(kind, { locations }), false);
  }
  assert.equal(missing(undefined, { content }), false);
  assert.equal(missing("read", { content }), false);
});

test("only meaningful raw input counts as permission detail", () => {
  for (const kind of ["execute", "edit", "delete", "move", "other", undefined] as const) {
    for (const rawInput of [null, "", "  \t", {}, [], "  {} ", " [  ] "]) {
      assert.equal(missing(kind, { rawInput }), true, `${kind} with ${JSON.stringify(rawInput)}`);
    }
    for (const rawInput of ["opaque", { action: "custom" }]) {
      assert.equal(missing(kind, { rawInput }), false);
    }
  }
});

test("v1 web and local searches keep separate labels, paths and commands", () => {
  for (const [kind, rawInput, expected] of [
    ["fetch", { url: "https://example.invalid/" }, "web"],
    ["search", { type: "webSearch", query: "sample", action: null }, "web"],
    ["search", { pattern: "sample", path: "C:\\作品\\一 二" }, "search"],
  ] as const) {
    const start = mergeTool({ toolCallId: "one", kind, rawInput });
    const done = mergeTool({ toolCallId: "one", status: "completed", rawOutput: "result" }, start);
    assert.equal(done.toolKind, expected);
    assert.deepEqual(done.paths, "path" in rawInput ? [rawInput.path] : []);
    assert.equal(done.command, undefined);
  }
});

test("a mixed file change needs review even when every target has a diff", () => {
  const edit: ToolCallUpdate = {
    toolCallId: "batch",
    kind: "edit",
    content: [
      ...content,
      { type: "diff", path: "other", oldText: "data", newText: "", _meta: { kind: "delete" } },
    ],
  };
  const merged = mergeTool(edit);
  assert.equal(merged.toolKind, "edit");
  assert.deepEqual(merged.paths, ["目录/a", "other"]);
  assert.ok(requiresReview(edit, merged));
});
