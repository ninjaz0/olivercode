import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  asyncMeta,
  BackgroundCommands,
  commandTail,
  supportsAsync,
  terminalOutput,
} from "../src/vendors/background.ts";

test("后台输出只读本次会话在临时目录的普通文件，拒绝冒用流编号和硬链接", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "oc-command-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(
    root,
    process.platform === "win32" ? "claude" : `claude-${process.getuid?.()}`,
    "project",
    "session",
    "tasks",
  );
  await mkdir(folder, { recursive: true });
  const path = join(folder, "job.output");
  await writeFile(path, "运行中");
  assert.equal(await commandTail(path, "session", "job", root), "运行中");
  assert.equal(await commandTail(path, "wrong", "job", root), undefined);
  assert.equal(await commandTail(path, "session", "wrong", root), undefined);
  await link(path, join(root, "other"));
  assert.equal(await commandTail(path, "session", "job", root), undefined);
  assert.equal(
    terminalOutput({ terminal_output: { terminal_id: "other", data: "secret" } }, "job"),
    undefined,
  );
  assert.ok(supportsAsync(asyncMeta));
  assert.equal(supportsAsync({ capabilities: ["asyncTasks"] }), false);
});

import { protectOutput } from "../src/vendors/redaction.ts";

test("跨两个输出片段的密钥会隐藏，其他输出保留", () => {
  let text = "";
  const emit = protectOutput(
    (event) => {
      if (event.type === "output") text += event.text;
    },
    ["simulated-token"],
  );
  emit({ type: "output", toolCallId: "x", text: "运行中 simulated-" });
  emit({ type: "output", toolCallId: "x", text: "token 完成", append: true });
  emit({ type: "end", reason: "end_turn" });
  assert.equal(text, "运行中 [已隐藏] 完成");
});

test("后台进度摘要只做占位，终端开始输出后不再覆盖，厂商可撤回停止选项", () => {
  let tail = "";
  const commands = new BackgroundCommands(
    (event) => {
      if (event.type === "output") tail = (event.append ? tail : "") + event.text;
    },
    () => {},
  );
  const receive = (sessionUpdate: string, extra: object) =>
    commands.consume(
      {
        method: "session/update",
        params: {
          sessionId: "task",
          update: { sessionUpdate, toolCallId: "tool", asyncTaskId: "job", ...extra },
        },
      },
      "task",
    );
  receive("async_task_spawned", { taskType: "shell", summary: "正在启动", canStop: true });
  assert.equal(tail, "正在启动");
  commands.output("tool", { text: "第一行", append: true });
  receive("async_task_progress", { summary: "待结束", canStop: false });
  commands.output("tool", { text: "第二行", append: true });
  assert.equal(tail, "第一行第二行");
  assert.equal(commands.get("tool")?.status.canStop, false);
  commands.clear();
});

test("回合结束时仍运行的服务，密钥跨过结束标记也必须隐藏", () => {
  let text = "";
  const emit = protectOutput(
    (event) => {
      if (event.type === "output") text += event.text;
    },
    ["simulated-token"],
  );
  emit({
    type: "tool",
    toolCallId: "service",
    status: "in_progress",
    paths: [],
    diffs: [],
    rawInputTruncated: false,
    detailsMissing: false,
    backgroundCommand: { id: "job", canStop: true, state: "running" },
  });
  emit({ type: "output", toolCallId: "service", text: "开始 simulated-" });
  emit({ type: "end", reason: "end_turn" });
  emit({ type: "output", toolCallId: "service", text: "token 完成", append: true });
  assert.equal(text, "开始 [已隐藏] 完成");
});
