import assert from "node:assert/strict";
import test from "node:test";
import { pendingDocument, takeDocument, toolDocument } from "../src/tool-documents.ts";

test("小应用文档只交付一次，隔离来源且没有表单、联网和嵌套页面", async () => {
  const url = toolDocument("<p>座位</p>");
  assert.ok(pendingDocument(url));
  const response = takeDocument(url);
  assert.ok(response);
  assert.match(await response.text(), /座位/);
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /sandbox allow-scripts;/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-popups|allow-forms/);
  for (const name of ["default-src", "connect-src", "frame-src", "form-action", "worker-src"])
    assert.ok(csp.includes(`${name} 'none'`));
  assert.equal(takeDocument(url), undefined);
});
