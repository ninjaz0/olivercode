import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk/unstable";
import { mergeTool } from "../src/details.ts";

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
