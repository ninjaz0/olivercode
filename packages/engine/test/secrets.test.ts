import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { Task, Turn } from "@olivercode/contracts";
import { Ledger } from "../src/ledger.ts";
import { Secrets } from "../src/secrets.ts";
import { sqlite } from "../src/store.ts";

test("同意后密钥放进只给自己读的临时文件，命令能读到，本轮结束、撤回来源或退出时删掉", async (t) => {
  const db = sqlite(":memory:", () => {});
  const ledger = new Ledger(db);
  const source = new AbortController();
  const stored = Buffer.from("  first line\nsecond'line\n");
  const vault = new Secrets(ledger, async () => ({ bytes: stored, invalidated: source.signal }));
  t.after(async () => {
    await vault.close();
    db.close();
  });
  const projectDir = process.cwd();
  const base = { taskId: "id", turnId: "turn", state: "running", startedAt: 0 };
  const task = Task.parse({
    ...base,
    projectDir,
    workDir: projectDir,
    createdAt: 0,
    updatedAt: 0,
    quota: { kind: "unknown" },
    agentId: "test",
  });
  db.transaction(() => {
    ledger.saveProject({ ...ledger.project(projectDir), trusted: true });
    ledger.saveTask(task);
    ledger.saveTurn({
      turn: Turn.parse({ ...base, skipped: [], undone: false }),
      plan: { text: "请求" },
    });
  });
  const scope = {
    taskId: "id",
    turnId: "turn",
    projectDir,
    agentId: "test",
    service: "短信",
    field: "Key",
    purpose: "确认",
  };
  const heard: string[] = [];
  async function fill(value: string = randomUUID()) {
    const response = vault.request(
      scope,
      new AbortController().signal,
      () => true,
      (v) => heard.push(v),
    );
    const { secret } = ledger.task("id");
    assert.ok(secret);
    const input = { taskId: "id", turnId: "turn", requestId: secret.requestId, value };
    await vault.handlers.submit(input);
    assert.equal(input.value, "");
    return response;
  }
  const value = `it's "$HOME" \\ ${randomUUID()}`;
  const given = await fill(value);
  assert.ok(!JSON.stringify(given).includes(value));
  assert.equal(readFileSync(given.file, "utf8"), value);
  assert.equal(heard.pop(), value);
  assert.ok(!given.file.startsWith(projectDir + sep));
  if (process.platform !== "win32") {
    assert.equal(statSync(given.file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(given.file)).mode & 0o777, 0o700);
    // The hint must work when pasted into a command as it is.
    assert.equal(
      execFileSync("sh", ["-c", `printf %s ${given.read}`], { encoding: "utf8" }),
      value,
    );
  } else {
    const command = `[Console]::Out.Write(${given.read})`;
    const out = execFileSync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      command,
    ]);
    assert.equal(out.toString(), value);
  }
  const other = await fill();
  assert.notEqual(other.file, given.file);
  vault.revoke("someone else");
  assert.ok(existsSync(given.file));
  vault.revoke("id");
  for (const { file } of [given, other]) assert.ok(!existsSync(dirname(file)));
  const reading = vault.request(scope, new AbortController().signal, () => true);
  const { secret } = ledger.task("id");
  assert.ok(secret);
  await vault.handlers.submitReference({
    taskId: "id",
    turnId: "turn",
    requestId: secret.requestId,
    reference: { sourceId: randomUUID(), vaultId: "v", itemId: "i", field: "password" },
  });
  const { file } = await reading;
  assert.equal(readFileSync(file, "utf8"), "  first line\nsecond'line\n");
  assert.ok(stored.every((b) => b === 0));
  source.abort();
  assert.ok(!existsSync(file));
  const cancel = new AbortController();
  const waiting = vault.request(scope, cancel.signal, () => true);
  cancel.abort();
  await assert.rejects(waiting, /secret_expired/);
  assert.equal(ledger.task("id").secret, undefined);
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const deadline = vault.request(scope, new AbortController().signal, () => true);
  const card = ledger.task("id").secret;
  assert.ok(card);
  t.mock.timers.tick(300000);
  const late = { taskId: "id", turnId: "turn", requestId: card.requestId, value: "unused" };
  await assert.rejects(vault.handlers.submit(late), /secret_expired/);
  await assert.rejects(deadline, /secret_expired/);
  assert.equal(late.value, "");
  assert.equal(ledger.task("id").secret, undefined);
  t.mock.timers.reset();
  const last = await fill();
  await vault.close();
  assert.ok(!existsSync(last.file));
  // A folder left by a process that no longer runs goes at the next start.
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const left = mkdtempSync(join(tmpdir(), `olivercode-secret-${gone}-`));
  writeFileSync(join(left, "x"), "x");
  await new Secrets(ledger).close();
  assert.ok(!existsSync(left));
});

test("历史只取当前任务、清空之后的消息，忽略思考和整轮或部分撤回，分页限长", (t) => {
  const db = sqlite(":memory:", () => {});
  t.after(() => db.close());
  const ledger = new Ledger(db);
  db.transaction(() => {
    for (const turnId of ["current", "undo", "partial", "other"]) {
      const taskId = turnId === "other" ? "another" : "t";
      ledger.saveTurn({
        turn: Turn.parse({
          taskId,
          turnId,
          state: "completed",
          startedAt: 0,
          skipped: [],
          undone: turnId === "undo",
          undonePaths: turnId === "partial" ? ["a"] : [],
        }),
        plan: { text: "不可见" },
      });
      const base = { taskId, turnId, at: 0 };
      ledger.saveEntry({ ...base, entryId: turnId, kind: "message", role: "user", text: "不可见" });
      if (turnId !== "current") continue;
      ledger.saveEntry({ ...base, entryId: "clear", kind: "divider", divider: "context_cleared" });
      ledger.saveEntry({
        ...base,
        entryId: "think",
        kind: "message",
        role: "thought",
        text: "不可见",
      });
      for (let i = 0; i < 10; i++)
        ledger.saveEntry({
          ...base,
          entryId: String(i),
          kind: "message",
          role: "assistant",
          text: String(i).repeat(650),
        });
    }
  });
  const page = db.history("t", 0);
  assert.equal(page.length, 8);
  assert.deepEqual(page[0], { role: "assistant", text: "9".repeat(600) });
  assert.deepEqual(
    db.history("t", 8).map((row) => row.text),
    ["1".repeat(600), "0".repeat(600)],
  );
});
