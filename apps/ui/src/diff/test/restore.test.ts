import assert from "node:assert/strict";
import { test } from "node:test";
import type { EngineEvent, EnginePort, Receipt, Request } from "@olivercode/contracts";
import {
  confirmConflict,
  createSession,
  defaults,
  type Restore,
  readPreview,
  sessionFor,
  skips,
  undoSelection,
} from "../restore.ts";
import { FixtureEngine } from "./fixture.ts";

async function preview(engine: FixtureEngine, path?: string) {
  return readPreview(engine, engine.task.taskId, engine.turn.turnId, path);
}
async function undo(engine: FixtureEngine, path: string) {
  const data = await preview(engine, path);
  const request = undoSelection(
    engine.task.taskId,
    engine.turn.turnId,
    data,
    new Set([path]),
    false,
  );
  assert.ok(request);
  return request;
}
function redo(engine: FixtureEngine): Restore {
  return {
    type: "redo",
    taskId: engine.task.taskId,
    turnId: engine.turn.turnId,
    commandId: crypto.randomUUID(),
  };
}

test("预检排除手动改过、已撤回和不安全的路径，跳过原因来自轮次和快照", async () => {
  const e = new FixtureEngine("edge");
  const selection = defaults((await preview(e)).files);
  assert.equal(selection.has("说明.md"), false);
  assert.equal(selection.has("不安全\u202Egnp.js"), false);
  assert.ok(selection.has("文档/新名.txt"));
  assert.equal(selection.has("旧名.txt"), false);
  assert.equal(skips(e.turn.skipped, e.skipped, e.skipped).length, 4);
  assert.equal(
    defaults((await preview(new FixtureEngine("partial"))).files).has("首页.html"),
    false,
  );
  const single = await preview(e, "说明.md");
  assert.equal(single.files.length, 1);
  assert.equal(defaults(single.files).size, 0);
  assert.equal(undoSelection("a", "b", single, new Set(["别的.txt"]), true), undefined);
  assert.equal(undoSelection("a", "b", single, new Set(), true), undefined);
  await assert.rejects(preview(new FixtureEngine("error")));
});

test("混有用户改动必须明确同意，选中后来改过的文件也不预先允许覆盖", async () => {
  const e = new FixtureEngine("mixed");
  const data = await preview(e);
  const selected = new Set(["说明.md"]);
  assert.equal(undoSelection("coffee", "latest", data, selected, false), undefined);
  const command = undoSelection("coffee", "latest", data, selected, true);
  assert.ok(command);
  assert.equal(command.confirmMixedChanges, true);
  assert.deepEqual(command.paths, ["说明.md"]);
  assert.equal(command.overwrite, undefined);
  const receipt = await e.request(command);
  assert.ok(receipt.type === "receipt" && receipt.status === "conflict");
  assert.equal(e.turn.canRedo, false);
  const next = confirmConflict(command, receipt, data);
  assert.ok(next?.type === "undo" && next.confirmMixedChanges);
  assert.notEqual(next.commandId, command.commandId);
  assert.deepEqual(next.overwrite, ["说明.md"]);
  await e.request(next);
  assert.deepEqual(e.turn.undonePaths, ["说明.md"]);
});

test("改名可逐次确认两端，不收无关路径、重复冲突和别的命令的回执", async () => {
  const e = new FixtureEngine("edge");
  const data = await preview(e);
  const command = await undo(e, "文档/新名.txt");
  const r: Receipt = {
    type: "receipt",
    commandId: command.commandId,
    status: "conflict",
    conflicts: ["旧名.txt"],
  };
  assert.equal(confirmConflict(command, { ...r, commandId: "wrong" }, data), undefined);
  assert.equal(confirmConflict(command, { ...r, conflicts: ["其他.js"] }, data), undefined);
  assert.equal(confirmConflict(command, { ...r, conflicts: [] }, data), undefined);
  const next = confirmConflict(command, r, data);
  assert.ok(next?.type === "undo");
  assert.deepEqual(next.paths, ["文档/新名.txt"]);
  assert.deepEqual(next.overwrite, ["旧名.txt"]);
  assert.equal(confirmConflict(next, { ...r, commandId: next.commandId }, data), undefined);
  const last = confirmConflict(
    next,
    { ...r, commandId: next.commandId, conflicts: ["文档/新名.txt"] },
    data,
  );
  assert.ok(last?.type === "undo");
  assert.deepEqual(last.overwrite, ["旧名.txt", "文档/新名.txt"]);
  assert.notEqual(last.commandId, next.commandId);
});

test("部分撤回两次，恢复时遇到冲突，确认后每次只恢复最近一批", async () => {
  const e = new FixtureEngine();
  await e.request(await undo(e, "首页.html"));
  await e.request(await undo(e, "脚本/价目.js"));
  assert.equal(e.turn.undone, false);
  assert.deepEqual(e.turn.undonePaths, ["首页.html", "脚本/价目.js"]);
  const command = redo(e);
  e.conflict = ["脚本/价目.js"];
  const receipt = await e.request(command);
  assert.ok(receipt.type === "receipt" && receipt.status === "conflict");
  const retry = confirmConflict(command, receipt);
  assert.ok(retry?.type === "redo");
  assert.deepEqual(retry.overwrite, e.conflict);
  assert.notEqual(command.commandId, retry.commandId);
  await e.request(retry);
  assert.deepEqual(e.turn.undonePaths, ["首页.html"]);
  assert.ok(e.turn.canRedo);
  await e.request(redo(e));
  assert.deepEqual(e.turn.undonePaths, []);
  assert.equal(e.turn.canRedo, false);
});

test("撤回中断后不报成功，继续与回退各走一遍", async () => {
  for (const direction of ["finish", "rollback"] as const) {
    const e = new FixtureEngine();
    const session = sessionFor(e, e.task.projectDir);
    e.interrupt = true;
    session.send(await undo(e, "首页.html"));
    assert.equal(session.get()?.receipt?.status, "interrupted");
    assert.equal(e.project.recoveryPending, true);
    await assert.rejects(preview(e));
    session.send({
      type: "recover",
      commandId: crypto.randomUUID(),
      projectDir: e.project.projectDir,
      direction,
    });
    assert.equal(session.get()?.receipt?.status, "done");
    assert.equal(e.project.recoveryPending, false);
    assert.deepEqual(e.turn.undonePaths, direction === "finish" ? ["首页.html"] : []);
  }
});

test("accepted、错误编号和断线均不成功，重查保留编号，最终事件可先于请求返回", async () => {
  const sent: Request[] = [];
  let notify: ((event: EngineEvent) => void) | undefined;
  const engine: EnginePort = {
    subscribe(listener) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    async request(r) {
      sent.push(r);
      if (sent.length === 1) throw new Error("offline");
      assert.ok("commandId" in r);
      return { type: "receipt", commandId: r.commandId, status: "accepted" };
    },
  };
  const session = createSession(engine);
  const command = redo(new FixtureEngine());
  assert.ok(session.send(command));
  assert.equal(session.send(command), false);
  await Promise.resolve();
  assert.equal(session.get()?.status, "unknown");
  assert.equal(session.send({ ...command, commandId: "new" }), false);
  session.send(command);
  await Promise.resolve();
  assert.equal(session.get()?.status, "waiting");
  assert.deepEqual(sent, [command, command]);
  const send = (commandId: string) =>
    notify?.({
      type: "receipt",
      seq: 1,
      at: 0,
      receipt: { type: "receipt", commandId, status: "done" },
    });
  send("wrong");
  assert.equal(session.get()?.receipt, undefined);
  send(command.commandId);
  assert.equal(session.get()?.receipt?.status, "done");
  assert.equal(notify, undefined);
});
