import assert from "node:assert/strict";
import { readFile, rename, symlink, truncate } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { SetupApi } from "@olivercode/contracts";
import type { ImportedConversation } from "../src/index.ts";
import { fixture as base, put } from "./fixture.ts";

const windows = process.platform === "win32";
// Imports skip folders under AppData, which is also where Windows keeps temporary
// files. The scan never opens the project, so its path can be an ordinary one.
async function fixture(t: TestContext) {
  const f = await base(t);
  if (!windows) return f;
  f.options.system.platform = "win32";
  return { ...f, task: "C:\\work\\任务" };
}

const asLines = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\r\n");
const sample = (id: string, cwd: string, text: string) =>
  asLines(
    { type: "session_meta", payload: { id, cwd } },
    { type: "event_msg", payload: { type: "user_message", message: text } },
    {
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    },
  );
const conversation = (cwd: string, sessionId: string) =>
  asLines(
    { cwd, sessionId, type: "user", message: { content: "任务" } },
    {
      cwd,
      sessionId,
      type: "assistant",
      message: {
        content: [
          { type: "thinking", text: "private" },
          { type: "text", text: "回复" },
        ],
      },
    },
    {
      cwd,
      sessionId,
      type: "user",
      message: { content: [{ type: "tool_result", content: "tool output" }] },
    },
  );

test("history is opt-in, skips bad rows and huge files, decodes BOMs and imports only selected plain text", async (t) => {
  const { homeDir, task, start, options } = await fixture(t);
  const sessions = join(homeDir, ".codex", "sessions", "2026", "01", "12");
  const projects = join(homeDir, ".claude", "projects", "folder");
  const saved: ImportedConversation[] = [];
  options.importConversation = async (item) => {
    if (saved.some((v) => v.sourceId === item.sourceId)) return "duplicate";
    saved.push(item);
    return "imported";
  };
  const api = start().handlers;
  await api.status({});
  await assert.rejects(api.importRun({ importIds: ["../outside"] }), { code: "scan_expired" });
  const text = "<img src=x onerror='bad()'> **保留原文**";
  const bytes = Buffer.concat([
    Buffer.from(`\ufeff${sample("s1", task, text)}\r\n{bad}\n`),
    Buffer.from([255, 10]),
    Buffer.alloc(530000, 65),
    Buffer.from("\n"),
    Buffer.from(
      asLines(
        {
          type: "response_item",
          payload: { type: "message", role: "developer", content: "system" },
        },
        { type: "response_item", payload: { type: "function_call", name: "do not import" } },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "完成" }],
          },
        },
      ),
    ),
  ]);
  const original = await put(join(sessions, "one.jsonl"), bytes);
  await put(
    join(sessions, "fallback.jsonl"),
    asLines(
      { type: "session_meta", payload: { id: "s2", cwd: task } },
      { type: "event_msg", payload: { type: "agent_message", message: "旧格式" } },
    ),
  );
  await put(join(sessions, "broken.jsonl"), Buffer.from([0xff, 0xff, 0xfe]));
  await put(join(sessions, "empty.jsonl"), "{}\n");
  const large = await put(join(sessions, "large.jsonl"), sample("large", task, "skip"));
  await truncate(large, 64 * 1024 * 1024);
  await put(
    join(projects, "one.jsonl"),
    Buffer.from(`\ufeff${conversation(task, "s3")}`, "utf16le"),
  );
  await put(
    join(projects, "two.jsonl"),
    Buffer.from(`\ufeff${conversation(task, "s4")}`, "utf16le").swap16(),
  );
  await put(join(projects, "subagents", "extra.jsonl"), conversation(task, "side"));
  const scan = await api.importScan({});
  SetupApi.methods.importScan.output.parse(scan);
  assert.equal(scan.items.length, 2);
  assert.equal(JSON.stringify(scan).includes("保留原文"), false);
  assert.equal(saved.length, 0);
  const codex = scan.items.find((i) => i.agentId === "codex");
  const claude = scan.items.find((i) => i.agentId === "claude");
  assert.ok(codex && claude);
  assert.equal(codex.conversations, 2);
  assert.equal(claude.conversations, 2);
  const selection = { importIds: [codex.importId, codex.importId] };
  assert.deepEqual(await api.importRun(selection), { imported: 2, skipped: 0 });
  assert.deepEqual(await api.importRun(selection), { imported: 0, skipped: 2 });
  assert.deepEqual(
    saved.find((s) => s.messages.length === 2)?.messages.map((m) => m.text),
    [text, "完成"],
  );
  assert.deepEqual(await readFile(original), bytes);
  assert.deepEqual(await api.importRun({ importIds: [claude.importId] }), {
    imported: 2,
    skipped: 0,
  });
  for (const item of saved.slice(2))
    assert.deepEqual(
      item.messages.map((m) => m.text),
      ["任务", "回复"],
    );
});

test("Windows grouping, stale selections and replacement of an entire directory by a link", async (t) => {
  const { homeDir, root, start, options } = await fixture(t);
  options.system.platform = "win32";
  const dir = join(homeDir, ".claude", "projects", "abc");
  const file = await put(join(dir, "1.jsonl"), conversation("D:\\工作", "one"));
  await put(join(dir, "2.jsonl"), conversation("d:\\工作", "two"));
  await put(join(dir, "3.jsonl"), conversation("../not-absolute", "invalid"));
  const seen: string[] = [];
  options.importConversation = async ({ sourceId }) => {
    seen.push(sourceId);
    return "imported";
  };
  const api = start().handlers;
  const first = (await api.importScan({})).items[0];
  assert.equal(first?.conversations, 2);
  assert.ok(first);
  await put(file, conversation("D:\\不同", "one"));
  assert.deepEqual(await api.importRun({ importIds: [first.importId] }), {
    imported: 1,
    skipped: 1,
  });
  const second = await api.importScan({});
  await assert.rejects(api.importRun({ importIds: [first.importId] }), { code: "scan_expired" });
  const moved = join(root, "moved");
  await rename(dir, moved);
  await symlink(moved, dir, "junction");
  assert.deepEqual(await api.importRun({ importIds: second.items.map((i) => i.importId) }), {
    imported: 0,
    skipped: 2,
  });
  assert.deepEqual(await api.importScan({}), { items: [] });
  assert.equal(seen.length, 1);
});

test("no sink or a failed write cannot be reported as a successful import", async (t) => {
  const { homeDir, task, options, start } = await fixture(t);
  await put(join(homeDir, ".codex", "sessions", "file.jsonl"), sample("s", task, "text"));
  for (const code of ["import_unavailable", "import_failed"]) {
    const api = start().handlers;
    const scan = await api.importScan({});
    await assert.rejects(api.importRun({ importIds: scan.items.map((i) => i.importId) }), {
      code,
      message: code,
    });
    options.importConversation = async () => {
      throw new Error("do not log");
    };
  }
});

test("导入按项目最近对话预选，90 天内勾选，更早的保留可选", async (t) => {
  const { homeDir, task, start } = await fixture(t);
  const sessions = join(homeDir, ".codex", "sessions");
  const now = Date.now();
  for (const [i, days] of [120, 89, 91].entries()) {
    const cwd = days === 91 ? join(task, "old") : task;
    const timestamp = new Date(now - days * 86400000).toISOString();
    await put(
      join(sessions, `${i}.jsonl`),
      asLines(
        { type: "session_meta", payload: { id: `project-${i}`, cwd } },
        { type: "event_msg", timestamp, payload: { type: "user_message", message: "请求" } },
      ),
    );
  }
  const { items } = await start().handlers.importScan({});
  assert.deepEqual(
    items.map((i) => [i.projectDir, i.conversations, i.suggested]),
    [
      [task, 2, true],
      [join(task, "old"), 1, false],
    ],
  );
});

test("Pi 只导入选中的普通问答，不导入工具调用和思考", async (t) => {
  const { homeDir, task, start, options } = await fixture(t);
  const saved: ImportedConversation[] = [];
  options.importConversation = async (item) => {
    saved.push(item);
    return "imported";
  };
  await put(
    join(homeDir, ".pi", "agent", "sessions", "demo", "x.jsonl"),
    asLines(
      { type: "session", id: "pi-history", cwd: task },
      { type: "message", message: { role: "user", content: "首问" } },
      { type: "message", message: { role: "toolResult", content: "工具结果" } },
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", text: "思考" },
            { type: "text", text: "答复" },
          ],
        },
      },
    ),
  );
  const api = start().handlers;
  const result = await api.importScan({});
  const item = result.items.find((i) => i.agentId === "pi");
  assert.ok(item);
  await api.importRun({ importIds: [item.importId] });
  assert.deepEqual(
    saved[0]?.messages.map((m) => m.text),
    ["首问", "答复"],
  );
});

test("不推荐系统、依赖目录和整个主目录，超长历史保留首问和最近消息", async (t) => {
  const { homeDir, task, start, options } = await fixture(t);
  const saved: ImportedConversation[] = [];
  options.importConversation = async (item) => {
    saved.push(item);
    return "imported";
  };
  const dir = join(homeDir, ".codex", "sessions");
  for (const [i, folder] of [
    homeDir,
    join(task, ".git", "cache"),
    join(task, "node_modules", "app"),
    windows ? "C:\\" : "/",
  ].entries())
    await put(join(dir, "excluded" + i + ".jsonl"), sample(String(i), folder, "跳过"));
  await put(
    join(dir, "long.jsonl"),
    [
      sample("long", task, "首问"),
      ...Array.from({ length: 240 }, (_, i) =>
        asLines({
          type: "response_item",
          payload: { type: "message", role: "assistant", content: "字".repeat(7000) + i },
        }),
      ),
    ].join("\n"),
  );
  const api = start().handlers;
  const result = await api.importScan({});
  assert.deepEqual(
    result.items.map((i) => i.projectDir),
    [task],
  );
  await api.importRun({ importIds: result.items.map((i) => i.importId) });
  const rows = saved[0]?.messages ?? [];
  assert.equal(rows[0]?.text, "首问");
  assert.ok(rows.at(-1)?.text.endsWith("239"));
  assert.ok(rows.length <= 100 && rows.map((r) => r.text).join("").length <= 64000);
});
