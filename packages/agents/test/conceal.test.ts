import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "../src/port.ts";
import { protectOutput } from "../src/vendors/redaction.ts";

test("本轮刚交出去的密钥，从下一段输出起就盖住，跨段打印也盖住", () => {
  const secrets: string[] = [];
  const seen: AgentEvent[] = [];
  const emit = protectOutput((event) => seen.push(event), secrets);
  const output = (text: string) =>
    emit({ type: "output", toolCallId: "t", text, append: true } as AgentEvent);
  output("开始 ");
  secrets.push("correct horse battery");
  output("密码是 correct ho");
  output("rse battery 完");
  emit({ type: "end" } as AgentEvent);
  const text = seen.map((e) => ("text" in e ? e.text : "")).join("");
  assert.equal(text, "开始 密码是 [已隐藏] 完");
});
