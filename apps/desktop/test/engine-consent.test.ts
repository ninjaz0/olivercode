import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EngineRequest } from "@olivercode/contracts";
import { authorizeEnginePaths } from "../src/engine-consent.ts";
import { parseCall } from "../src/wire.ts";

test("每种引擎请求都登记路径来源，新类型和新增的路径字段需要单独核对", () => {
  const expected: Record<string, string[]> = {
    projectDir: [
      "trust",
      "inspect",
      "login",
      "logout",
      "refresh_quota",
      "relocate",
      "save_project",
      "untrust",
      "recover",
      "copy_options",
      "project_repos",
      "attach_repo",
      "project",
      "move_task",
      // Both name the original project, which has to be chosen and trusted.
      "prepare_copy",
      "project_advice",
    ],
    "attachments,projectDir": ["create"],
    attachments: ["send", "steer", "answer", "enqueue", "edit_queued"],
    "overwrite,paths": ["put_back", "undo"],
    overwrite: ["undo_put_back", "rewind", "redo"],
    path: ["task_diff", "diff"],
    "paths,projectDir": ["generate_text"],
    // Drafts store file descriptors only. Sending rechecks every attachment.
    "": [
      "draft",
      "cancel_login",
      "continue",
      "stop",
      "stop_command",
      "detach_commands",
      "skip_backup",
      "approve",
      "fork",
      "branch",
      "ask_side",
      "accept_plan",
      "dismiss_plan",
      "set_goal",
      "pause_goal",
      "remove_copy",
      // The engine keeps the folder of a copy. None of these can name one.
      "restore_copy",
      "restore_copy_preview",
      "clean_copy_cache",
      "cancel_prepare_copy",
      "set_config",
      "rename",
      "pin",
      "mark_read",
      "delete",
      "remove_queued",
      "send_queued",
      "switch_agent",
      "clear_context",
      "compact",
      "set_permission",
      "set_box",
      "set_auto_resume",
      "set_group",
      "save_group",
      "delete_group",
      "cleanup",
      "reply",
      "tasks",
      "search",
      "task_changes",
      "projects",
      "groups",
      "storage",
      "usage",
      "put_back_preview",
      "copies",
      "conversation",
      "context_info",
      "output",
      "find",
      "changes",
      "undo_preview",
      "events",
      "agents",
      "move_group",
      "move_tasks",
      "set_auto_settle",
      "confirm_settlement",
      "undo_settlement",
      "step_estimate",
      "cancel_step_estimate",
      "prompt_history",
      "suggest_prompt",
      "snooze_times",
      "settlement_preview",
      "settlement_batches",
    ],
  };
  const actual: Record<string, string> = {};
  function inspect(schema: unknown) {
    const node = schema as { options?: unknown[]; shape: { type: { value: string } } };
    if (node.options) return node.options.forEach(inspect);
    const fields = Object.keys(node.shape)
      .filter((k) => /path|folder|dir$|overwrite|attachments/i.test(k))
      .sort();
    actual[node.shape.type.value] = fields.join(",");
  }
  inspect(EngineRequest);
  assert.deepEqual(
    actual,
    Object.fromEntries(
      Object.entries(expected).flatMap(([key, names]) => names.map((n) => [n, key])),
    ),
  );
});

test("桌面端接受严格校验的工作流请求，按项目和任务核对文件名的授权", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-grant-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const envelope = (input: unknown) =>
    parseCall({ service: "engine", method: "request", input }).input;
  const estimate = { type: "step_estimate", requestId: "1", days: 90 };
  assert.deepEqual(envelope(estimate), estimate);
  assert.throws(() => envelope({ ...estimate, file: "extra" }));
  const check = (input: unknown, known = true, trusted = true, source = true) =>
    authorizeEnginePaths(
      EngineRequest.parse(input),
      new Set(known ? [root] : []),
      root,
      async (dir) => trusted && dir === root,
      async () => (source ? root : undefined),
    );
  for (const input of [
    { type: "prepare_copy", commandId: "prepare", projectDir: root },
    { type: "project_advice", projectDir: root },
  ]) {
    await check(input);
    await assert.rejects(check(input, false), /folder_not_selected/);
    await assert.rejects(check(input, true, false), /untrusted_project/);
  }
  const request = {
    type: "generate_text",
    purpose: "commit",
    requestId: "2",
    input: "更新说明",
    paths: ["已删除/说明.md"],
  };
  await assert.rejects(check(request), /folder_not_selected/);
  const full = { ...request, projectDir: root };
  await check(full);
  await assert.rejects(check(full, false), /folder_not_selected/);
  await assert.rejects(check(full, true, false), /untrusted_project/);
  for (const path of ["/a", "C:\\a", "../a", "子目录/../a"])
    await assert.rejects(check({ ...full, paths: [path] }), /access_denied/);
  const move = {
    type: "move_task",
    taskId: "t",
    turnId: "r",
    newTaskId: "n",
    commandId: "c",
    projectDir: root,
  };
  await check(move);
  await assert.rejects(check(move, false), /folder_not_selected/);
  await assert.rejects(check(move, true, false), /untrusted_project/);
  await assert.rejects(check(move, true, true, false), /untrusted_project/);
});
