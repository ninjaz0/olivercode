import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ConnectDraft } from "@olivercode/contracts";
import { catalog } from "./catalog.ts";

test("内置工具只预填普通草稿，地址和命令都有出处", async () => {
  const docs = await readFile(
    new URL("../../../../../../docs/connect.md", import.meta.url),
    "utf8",
  );
  assert.equal(catalog.length, 6);
  assert.equal(new Set(catalog.map((p) => p.name)).size, 6);
  let local = 0;
  for (const item of catalog) {
    const draft = ConnectDraft.parse({ ...item, fields: [], start: "onDemand", remind: true });
    const target = draft.target;
    const row = docs.split("\n").find((line) => line.includes(`[${item.name}](https://`));
    assert.ok(row);
    if (target.kind === "url") {
      const u = new URL(target.url);
      assert.equal(u.protocol, "https:");
      assert.equal(u.username + u.password + u.search + u.hash, "");
      assert.equal(target.oauth, undefined);
      assert.ok(row.includes(target.url));
    } else {
      local++;
      assert.deepEqual(target, {
        kind: "local",
        command: "npx",
        args: ["-y", "@playwright/mcp@latest"],
      });
      assert.ok(row.includes([target.command, ...target.args].join(" ")));
    }
  }
  assert.equal(local, 1);
});
