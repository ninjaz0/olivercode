import assert from "node:assert/strict";
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { AppSettings, Entry, ScheduleDraft, Tool } from "@olivercode/contracts";
import { notice } from "../../../apps/desktop/src/activity.ts";
import { fixture, temporary } from "../../engine/test/fixture.ts";
import { createTools } from "../../tools/src/index.ts";
import { createSchedules, pendingSeeds, systemClock } from "../src/index.ts";
import { RunText, sentence } from "../src/notes.ts";

test("只记最后一段回复的第一句话，不把 Markdown、隐藏控制符或半个字写进历史", () => {
  const text = new RunText();
  function append(entryId: string, role: string, body: string, messageId?: string) {
    text.append(
      Entry.parse({
        entryId,
        taskId: "t",
        turnId: "one",
        at: 1,
        kind: "message",
        role,
        text: body,
        messageId,
      }),
    );
  }
  append("question", "user", "开始");
  append("early", "assistant", "先看看。", "a");
  append("hidden", "thought", "思考");
  append("b1", "assistant", "## **共 23 单**，合计 4,812.", "b");
  append("b2", "assistant", "50 元，见 [明细](https://example.org)。还有第二句。", "b");
  assert.equal(text.entryId, "question");
  assert.equal(sentence(text.answer), "共 23 单，合计 4,812.50 元，见 明细。");
  assert.equal(sentence("🍉".repeat(130)), "🍉".repeat(120));
  assert.equal(sentence("- `a_b.txt`\u202e <img src=x>已生成！下一句"), "a_b.txt 已生成！");
});

test("真引擎续做时安静标记和空回答都不提醒，普通、等待、失败各自保留记录与入口", async (t) => {
  const temp = temporary(t);
  const f = await fixture(
    t,
    {
      turns: [
        [{ op: "marker", value: "QUIET" }],
        [],
        [{ op: "text", text: "**汇总了 23 单**。第二句。" }],
        [{ op: "permission", kind: "edit", title: "改 汇总.xlsx" }, { op: "crash" }],
      ],
    },
    3,
    temp,
  );
  await f.trust();
  const engine = f.engine;
  const service = createSchedules({
    dir: join(temp.root, "schedules"),
    clock: systemClock,
    engine,
    agentAvailable: () => true,
    tools: {
      list: async () => ({ tools: [] }),
      prepare: async () => {
        throw new Error("unexpected");
      },
    },
  });
  temp.cleanup.defer(() => service.close());
  const api = service.handlers;
  const { scheduleId } = await api.save({
    schedule: ScheduleDraft.parse({
      work: { kind: "text", text: "检查订单" },
      projectDir: await realpath(f.projectDir),
      agentId: "test",
      mode: "same",
      quiet: true,
      cadence: { kind: "every", minutes: 60 },
    }),
  });
  const prefs = AppSettings.parse({}).notify;
  const input = { scheduleId };
  for (const [i, note] of ["没什么事", "没什么事", "汇总了 23 单。", "改 汇总.xlsx"].entries()) {
    const run = await api.runNow(input);
    assert.ok(run.taskId);
    const result = await f.wait(i === 3 ? "awaiting_approval" : "completed", run.taskId);
    assert.equal(result.task.scheduleId, scheduleId);
    assert.equal(result.task.permission, "ask");
    assert.equal(result.task.unread, i >= 2);
    assert.equal(!!notice(result.task, prefs), i >= 2);
    const { runs } = await api.runs(input);
    assert.equal(runs.length, i + 1);
    const last = runs[0];
    assert.equal(last?.state, i === 3 ? "waiting" : "done");
    assert.equal(last?.note, note);
    assert.equal(
      last?.entryId,
      result.entries.find(
        (e) => e.turnId === result.task.turnId && e.kind === "message" && e.role === "user",
      )?.entryId,
    );
    assert.equal(new Set(runs.map((r) => r.entryId)).size, runs.length);
    if (i === 2) {
      // A permission granted on an intervening interactive turn must not be
      // silently inherited by the next unattended send.
      await f.send({
        type: "set_permission",
        taskId: run.taskId,
        commandId: "interactive",
        permission: "all",
      });
      assert.equal((await f.conversation(run.taskId)).task.permission, "all");
    }
    if (i === 3) {
      const entry = result.entries.findLast((e) => e.kind === "approval");
      assert.ok(entry?.kind === "approval");
      const allow = entry.approval.options.find((o) => o.kind === "allow_once");
      assert.ok(allow);
      await f.send({
        type: "approve",
        taskId: run.taskId,
        commandId: "approve",
        requestId: entry.approval.requestId,
        optionId: allow.optionId,
      });
      const failed = await f.wait("failed", run.taskId);
      assert.equal(failed.task.unread, true);
      assert.ok(notice(failed.task, prefs));
      const updated = (await api.runs(input)).runs[0];
      assert.equal(updated?.state, "failed");
      assert.equal(updated?.note, undefined);
    }
  }
});

test("带模板的任务断在派发前或安装后，重开只安装一次，续做保留用户改动", async (t) => {
  for (const when of ["before", "after"]) {
    const temp = temporary(t);
    const dir = join(temp.root, "schedules");
    const tools = createTools({
      builtinDir: resolve(import.meta.dirname, "../../../tools"),
      dataDir: join(temp.root, "tools"),
    });
    temp.cleanup.defer(() => tools.close());
    const tool = Tool.parse(
      (await tools.handlers.list({})).tools.find((item) =>
        item.files?.some((file) => file.path === "汇总模板.xlsx"),
      ),
    );
    const values = Object.fromEntries(
      tool.manifest.blanks.map((blank) => [blank.name, blank.value || "测试"]),
    );
    const f = await fixture(
      t,
      {
        turns: [
          [{ op: "text", text: "**第一次**好了。还要再看。" }],
          [{ op: "text", text: "第二次好了。" }],
        ],
      },
      3,
      temp,
      {
        resolveSeed: tools.resolveSeed,
        releaseSeed: tools.releaseSeed,
        async listSeeds() {
          const keep = await pendingSeeds(dir);
          return (await tools.listSeeds()).filter((seed) => !keep.has(seed));
        },
      },
    );
    await f.trust();
    let disconnected = false;
    const start = () =>
      createSchedules({
        dir,
        clock: systemClock,
        agentAvailable: () => true,
        engine: {
          subscribe: (listener) => f.engine.subscribe(listener),
          async request(input) {
            if (input.type !== "create" || disconnected) return f.send(input);
            disconnected = true;
            if (when === "after") {
              await f.send(input);
              await f.wait("completed", input.taskId);
            }
            throw new Error("lost_receipt");
          },
        },
        tools: { ...tools.handlers, releaseSeed: tools.releaseSeed },
      });
    let schedules = start();
    temp.cleanup.defer(() => schedules.close());
    const draft = ScheduleDraft.parse({
      agentId: "test",
      projectDir: await realpath(f.projectDir),
      mode: "same",
      cadence: { kind: "every", minutes: 60 },
      work: { kind: "tool", toolId: tool.toolId, values },
    });
    const { scheduleId } = await schedules.handlers.save({ schedule: draft });
    const input = { scheduleId };
    const first = await schedules.handlers.runNow(input);
    assert.ok(first.taskId);
    assert.equal(first.reason, "confirming");
    await schedules.close();
    await f.reopen();
    schedules = start();
    await schedules.start();
    const [recovered] = (await schedules.handlers.runs(input)).runs;
    assert.equal(recovered?.runId, first.runId);
    const completed = await f.wait("completed", first.taskId);
    assert.equal(completed.turns.length, 1);
    const [saved] = (await schedules.handlers.runs(input)).runs;
    assert.equal(saved?.note, "第一次好了。");
    assert.ok(saved?.entryId);
    const folders = await readdir(f.projectDir);
    assert.equal(folders.length, 1);
    const folder = folders[0];
    assert.ok(folder);
    const file = join(f.projectDir, folder, "汇总模板.xlsx");
    assert.ok((await readFile(file)).length);
    await writeFile(file, "用户编辑");
    const next = await schedules.handlers.runNow(input);
    assert.equal(next.taskId, first.taskId);
    assert.equal((await f.wait("completed", first.taskId)).turns.length, 2);
    assert.equal(await readFile(file, "utf8"), "用户编辑");
    assert.deepEqual(await readdir(f.projectDir), folders);
    assert.deepEqual(
      (await schedules.handlers.runs(input)).runs.map((r) => r.note),
      ["第二次好了。", "第一次好了。"],
    );
    assert.deepEqual(await tools.listSeeds(), []);
  }
});
