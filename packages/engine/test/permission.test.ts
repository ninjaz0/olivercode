import assert from "node:assert/strict";
import { linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Approval } from "@olivercode/contracts";
import { trace } from "@olivercode/testing-agent";
import { waitFor } from "../../testing-agent/test/wait.ts";
import { editTarget, safeEdit } from "../src/permission.ts";
import { fixture, temporary } from "./fixture.ts";

test("every path must be a plain edit inside the folder, including raw input and diff paths", async (t) => {
  const root = realpathSync.native(temporary(t).root);
  const project = join(root, "project");
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(project, "link"), process.platform === "win32" ? "junction" : "dir");
  writeFileSync(join(outside, "old"), "foreign");
  linkSync(join(outside, "old"), join(project, "hard"));
  const approval = Approval.parse({
    title: "编辑",
    requestId: "a",
    status: "pending",
    options: [],
    toolKind: "edit",
    paths: ["ok"],
    diffs: [{ path: "ok", newText: "hi" }],
    detailsMissing: false,
  });
  assert.equal(await safeEdit(project, approval), true);
  for (const path of [
    "../outside",
    "link/doc",
    "link/../safe",
    "hard",
    ".GIT/config",
    join(outside, "file"),
    "",
  ]) {
    assert.equal(await safeEdit(project, { ...approval, paths: ["ok", path] }), false, path);
  }
  assert.equal(
    await safeEdit(project, { ...approval, rawInput: JSON.stringify({ path: "../outside" }) }),
    false,
  );
  assert.equal(
    await safeEdit(project, { ...approval, diffs: [{ path: "link/hidden", newText: "no" }] }),
    false,
  );
  assert.equal(await safeEdit(project, { ...approval, detailsMissing: true }), false);
  assert.equal(await safeEdit(project, { ...approval, rawInput: '{"args":["run"]}' }), false);
  assert.equal(editTarget("C:/Work", "c:/WORK/Docs/a", "win32"), "Docs\\a");
  for (const target of [
    "C:/Worker/f",
    "D:/work/path",
    "../file",
    "C:filename",
    "nul.txt",
    "name:stream",
    "x. /f",
    ".git/config",
  ])
    assert.equal(editTarget("C:/Work", target, "win32"), undefined, target);
});

test("edit permits only known edits, a bundled command stays pending until all, and the choice is recorded", async (t) => {
  const { send, trust, projectDir, wait, agentDir } = await fixture(t, {
    turns: [
      [
        { op: "commands", names: ["help"] },
        { op: "permission", toolId: "safe", kind: "edit", diffs: ["safe"] },
        {
          op: "permission",
          kind: "edit",
          diffs: ["doc"],
          input: { command: "other" },
          title: "附带命令",
        },
      ],
    ],
  });
  await trust();
  await send({
    type: "create",
    commandId: "c",
    projectDir,
    agentId: "test",
    taskId: "t",
    permission: "edit",
    text: "编辑",
  });
  await wait("awaiting_approval");
  await waitFor(t, () => assert.ok(trace(agentDir).some((l) => l.includes("allow:1"))));
  const pending = await wait("awaiting_approval");
  assert.equal(pending.task.pending, "附带命令");
  assert.equal(pending.task.commands[0]?.name, "help");
  await assert.rejects(
    send({ type: "set_permission", commandId: "a", taskId: "t", permission: "auto" }),
    /unsupported/,
  );
  await send({ type: "set_permission", commandId: "b", taskId: "t", permission: "all" });
  const result = await wait("completed");
  assert.deepEqual(
    result.entries.flatMap((e) => (e.kind === "approval" ? [e.approval.automatic] : [])),
    [true, true],
  );
});
for (const conflict of ["manual", "stop", "mode", "none"] as const)
  test(`adapter review settles a pending request exactly once with ${conflict}`, async (t) => {
    const { send, trust, wait, agentDir, create } = await fixture(t, {
      review: "allow",
      reviewAfter: conflict === "none" ? undefined : conflict === "mode" ? "steer" : "permission",
      turns: [[{ op: "permission" }]],
    });
    await trust();
    await create();
    const first = await wait("awaiting_approval");
    const a = first.entries.find((e) => e.kind === "approval");
    assert.ok(a?.kind === "approval");
    await send({ type: "set_permission", commandId: "a", taskId: "t", permission: "auto" });
    await waitFor(t, () => assert.ok(trace(agentDir).includes("review")));
    if (conflict === "mode") {
      await send({ type: "set_permission", commandId: "ask", taskId: "t", permission: "ask" });
      const sent = await send({ type: "steer", commandId: "more", taskId: "t", text: "补充" });
      assert.ok(sent.type === "receipt" && sent.status === "done");
      await waitFor(t, () => assert.ok(trace(agentDir).includes("review returned")));
      const pending = await wait("awaiting_approval");
      assert.equal(pending.entries.find((e) => e.kind === "approval")?.approval.status, "pending");
    }
    if (conflict === "manual" || conflict === "mode")
      await send({
        type: "approve",
        commandId: "manual",
        taskId: "t",
        requestId: a.approval.requestId,
        optionId: "deny",
      });
    if (conflict === "stop") await send({ type: "stop", taskId: "t", commandId: "stop" });
    const final = await wait(conflict === "stop" ? "stopped" : "completed");
    const approval = final.entries.find((e) => e.kind === "approval")?.approval;
    assert.equal(approval?.automatic, conflict === "none" ? true : undefined);
    assert.equal(
      approval?.selected,
      conflict === "none" ? "allow:1" : conflict === "stop" ? undefined : "deny",
    );
    assert.equal(approval?.status, conflict === "stop" ? "cancelled" : "answered");
    const events = trace(agentDir);
    const reply = events.findIndex((l) => l.startsWith("permission "));
    assert.equal(events.filter((l) => l.startsWith("permission ")).length, 1);
    const response = events.indexOf("review returned");
    assert.ok(response >= 0);
    assert.equal(response < reply, conflict === "mode" || conflict === "none");
  });

test("a command followed by an edit-only patch of the same tool still needs a decision", async (t) => {
  const { trust, wait, projectDir, send, agentDir } = await fixture(t, {
    turns: [
      [
        { op: "tool", details: true, input: { command: "operation" } },
        { op: "permission", kind: "edit", input: { path: "ok", content: "text" }, diffs: ["ok"] },
      ],
    ],
  });
  await trust();
  await send({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "c",
    projectDir,
    text: "修改",
    permission: "edit",
  });
  const pending = await wait("awaiting_approval");
  const req = pending.entries.find((e) => e.kind === "approval");
  assert.ok(req?.approval.detailsMissing);
  await send({ type: "stop", commandId: "stop", taskId: "t" });
  assert.ok(!trace(agentDir).some((line) => line.includes("allow:1")));
});
test("the declared adapter reviewer can deny an action, without conferring any permanent grant", async (t) => {
  const { trust, wait, send, projectDir, agentDir } = await fixture(t, {
    review: "reject",
    turns: [[{ op: "permission" }, { op: "text", text: "must not run" }]],
  });
  await trust();
  await send({ type: "inspect", agentId: "test", commandId: "inspect" });
  await send({
    type: "create",
    taskId: "t",
    agentId: "test",
    commandId: "auto",
    projectDir,
    text: "检查",
    permission: "auto",
  });
  const result = await wait("completed");
  assert.ok(
    result.entries.some(
      (e) => e.kind === "approval" && e.approval.automatic && e.approval.selected === "deny",
    ),
  );
  assert.ok(!result.entries.some((e) => e.kind === "message" && e.text === "must not run"));
  assert.equal(trace(agentDir).filter((l) => l === "review").length, 1);
});

test("edit asks for agent instructions and control files even in new subtrees or alternate spellings", async (t) => {
  const project = realpathSync.native(join(temporary(t).root, "project"));
  const req = Approval.parse({
    requestId: "review",
    title: "改文件",
    status: "pending",
    options: [],
    toolKind: "edit",
    paths: ["ok"],
    diffs: [{ path: "ok", newText: "ok" }],
    detailsMissing: false,
  });
  for (const path of [
    ".claude/settings.json",
    ".codex/config.toml",
    ".agents/skills/a",
    ".agent/hooks",
    ".gemini/settings.json",
    ".antigravity/workflows/a",
    ".codebuddy/rules",
    ".trae/a",
    ".cursor/rules/one.mdc",
    ".mcp.json",
    ".husky/pre-commit",
    ".githooks/pre-push",
    ".vscode/tasks.json",
    ".idea/settings",
    ".devcontainer/devcontainer.json",
    ".envrc",
    ".gitattributes",
    ".gitmodules",
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    "CLAUDE.local.md",
    "CODEBUDDY.local.md",
    ".cursorrules",
    "AGENTS.override.md",
    ".agents.md",
    ".devin/rules/test.md",
    ".env.local",
    ".c\u043edex/commands/a",
    "\u0391GENTS.md",
    "AGENTS~1.MD",
    "GITATT~2",
    "CLAB21~2/settings.json",
    "ＣＬＡＵＤＥ．ｍｄ",
    ".cOdEX/skills",
    ".cod\u200bex/file",
    "AG\u0301ENTS.md",
    ".github/hooks/setup.json",
    "项目.code-workspace",
    "opencode.jsonc",
    ".kiro/hooks",
    "app.instructions.md",
    "SKILL.md",
    ".claude.json",
    "mcp_config.json",
    ".clinerules",
    ".cursorignore",
  ]) {
    const nested = join("new", path);
    assert.equal(await safeEdit(project, { ...req, paths: ["ok", nested] }), false, path);
    assert.equal(
      await safeEdit(project, { ...req, diffs: [{ path: join(project, nested), newText: "" }] }),
      false,
      path,
    );
    assert.equal(
      await safeEdit(project, { ...req, rawInput: JSON.stringify({ file_path: nested }) }),
      false,
      path,
    );
  }
  for (const path of [
    "agent-guide.md",
    "README.md",
    "Пример.md",
    "文档/使用 Claude.md",
    "my.codex/project.md",
  ])
    assert.equal(await safeEdit(project, { ...req, paths: [path] }), true, path);
  const subdir = join(project, ".vscode", "sub");
  mkdirSync(subdir, { recursive: true });
  assert.equal(await safeEdit(subdir, req), false);
});

test("edit requests a decision on project rules and all still uses allow_once", async (t) => {
  const { send, trust, wait, projectDir, agentDir } = await fixture(t, {
    turns: [[{ op: "permission", kind: "edit", diffs: ["nested/.cOdEX/config.toml"] }]],
  });
  await trust();
  await send({
    type: "create",
    commandId: "c",
    agentId: "test",
    taskId: "t",
    projectDir,
    text: "修改",
    permission: "edit",
  });
  const pending = await wait("awaiting_approval");
  assert.ok(pending.entries.some((e) => e.kind === "approval" && !e.approval.automatic));
  assert.ok(!trace(agentDir).some((line) => line.startsWith("permission ")));
  await send({ type: "set_permission", commandId: "allow", taskId: "t", permission: "all" });
  const done = await wait("completed");
  const approval = done.entries.find((e) => e.kind === "approval")?.approval;
  assert.equal(approval?.automatic, true);
  assert.equal(approval?.selected, "allow:1");
});

test("only a complete edit accepts a boolean replace_all, and Write aliases remain path checked", async (t) => {
  const project = realpathSync.native(join(temporary(t).root, "project"));
  const request = Approval.parse({
    title: "编辑",
    requestId: "r",
    status: "pending",
    options: [],
    toolKind: "edit",
    detailsMissing: false,
  });
  const check = (input: unknown) =>
    safeEdit(project, { ...request, rawInput: JSON.stringify(input) });
  const raw = { file_path: "文件.txt", old_string: "原文", new_string: "新文" };
  assert.equal(await check({ ...raw, replace_all: true }), true);
  assert.equal(await check({ ...raw, replace_all: "true" }), false);
  assert.equal(await check({ ...raw, replace_all: true, command: "echo sample" }), false);
  assert.equal(await check({ file_path: "文件.txt", content: "新文", replace_all: true }), false);
  assert.equal(await check({ path: "文件.txt", file_text: "新文" }), true);
  assert.equal(await check({ path: "../文件.txt", file_content: "新文" }), false);
  assert.equal(
    await check({ path: "文件.txt", file_content: "新文", file_path: "../文件.txt" }),
    false,
  );
  assert.equal(await check({ notebook_path: "笔记", edit_mode: "delete" }), false);
});
