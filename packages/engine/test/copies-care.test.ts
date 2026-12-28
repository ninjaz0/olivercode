import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSettings, type Command, copyPreferences, Response } from "@olivercode/contracts";
import { type SnapshotOptions, Snapshots } from "@olivercode/snapshots";
import { testingAgent } from "@olivercode/testing-agent";
import { fixture, gitPath, temporary } from "./fixture.ts";

type F = Awaited<ReturnType<typeof fixture>>;
const day = 86400000;
const settings = (copies: unknown) => AppSettings.parse({ copies }).copies;
const echo = {
  turns: [[{ op: "echo" as const }], [{ op: "echo" as const }], [{ op: "echo" as const }]],
};
const write = (root: string, path: string, content: string | Buffer) =>
  writeFileSync(join(root, path), content);
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const link = (source: string, target: string) =>
  symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
async function command(f: F, c: Command) {
  const result = Response.parse(await f.send(c));
  assert.equal(result.type, "receipt");
  return result;
}
async function start(f: F, taskId = "t", batchId?: string, fromTaskId?: string) {
  await command(f, {
    type: "create",
    commandId: `create-${taskId}`,
    projectDir: f.projectDir,
    taskId,
    batchId,
    agentId: "test",
    text: "开始",
    copy: { fromTaskId },
  });
  const { task } = await f.wait("completed", taskId);
  assert.ok(task.workspace.kind === "copy" && task.workspace.state === "ready");
  return task;
}
async function list(f: F) {
  const r = Response.parse(await f.send({ type: "copies" }));
  assert.equal(r.type, "copies");
  return r.copies;
}
async function preview(f: F) {
  const r = Response.parse(await f.send({ type: "restore_copy_preview", taskId: "t" }));
  assert.equal(r.type, "restore_copy_preview");
  return r;
}
const restore = (f: F, version: string, commandId = "restore") =>
  command(f, { type: "restore_copy", taskId: "t", version, commandId });
const clean = (f: F, commandId = "clean") => command(f, { type: "cleanup", commandId });
const remove = (f: F, cleanup = true) =>
  command(f, { type: "remove_copy", taskId: "t", commandId: "remove", cleanup });
function interruptAfterWrite(t: TestContext) {
  const open = Snapshots.open.bind(Snapshots);
  let armed = false;
  t.mock.method(Snapshots, "open", (options: SnapshotOptions) =>
    open({
      ...options,
      afterFile() {
        if (armed) {
          armed = false;
          throw new Error("power loss");
        }
      },
    }),
  );
  return () => {
    armed = true;
  };
}
function future(t: TestContext) {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  return (days: number) => {
    now += days * day;
    return now;
  };
}

test("each project inherits or overrides cleanup and new-task choices, including Windows aliases", async (t) => {
  const temp = temporary(t);
  const projectDir = realpathSync.native(join(temp.root, "project"));
  const copies = settings({
    place: "copy",
    removeAfterDays: 7,
    projects: {
      [projectDir]: {
        place: "folder",
        cleanup: { keepReturned: true, keepUnchanged: true, removeAfterDays: 7 },
      },
      "C:\\Work": { place: "folder" },
    },
  });
  assert.equal(copyPreferences(copies, "c:/work").place, "folder");
  assert.equal(copyPreferences(copies, "d:/work").place, "copy");
  const f = await fixture(t, echo, 3, temp, { copies });
  await f.trust();
  const a = await start(f);
  const b = await start(f, "b");
  write(b.workDir, "x", "B");
  assert.equal(
    (await command(f, { type: "put_back", taskId: "b", commandId: "put" })).status,
    "done",
  );
  assert.deepEqual((await list(f)).map((c) => [c.status, c.keep]).sort(), [
    ["returned", "protected"],
    ["unchanged", "protected"],
  ]);
  assert.equal((await remove(f)).error, "protected_copy");
  future(t)(8);
  await clean(f);
  assert.ok(existsSync(a.workDir) && existsSync(b.workDir));
  await f.engine.updateSettings({ copies: settings({ removeAfterDays: 7, keepReturned: true }) });
  await clean(f, "inherit");
  assert.ok(!existsSync(a.workDir) && existsSync(b.workDir));
  write(projectDir, "x", "new original");
  assert.equal((await list(f))[0]?.status, "unsaved");
  await f.engine.updateSettings({ copies: settings({ removeAfterDays: 7 }) });
  await clean(f, "still-needed");
  assert.equal(read(b.workDir, "x"), "B");
});

test("settled copies have an independent clock, reset after reactivation, and a terminal holds them", async (t) => {
  let terminal = false;
  const f = await fixture(t, echo, 3, undefined, {
    copies: settings({ removeAfterDays: 7, removeSettledAfterDays: 7 }),
    copyInUse: () => terminal,
  });
  await f.trust();
  const { workDir } = await start(f);
  const advance = future(t);
  const box = (box: "active" | "settled", commandId: string) =>
    command(f, { type: "set_box", taskId: "t", box, commandId });
  const first = advance(6);
  await box("settled", "one");
  assert.equal((await list(f))[0]?.settledAt, first);
  advance(4);
  await clean(f);
  assert.ok(existsSync(workDir));
  await box("active", "two");
  assert.equal((await f.conversation()).task.settledAt, undefined);
  const second = advance(1);
  await box("settled", "three");
  await f.reopen();
  assert.equal((await list(f))[0]?.settledAt, second);
  advance(5);
  await clean(f, "recent");
  assert.ok(existsSync(workDir));
  terminal = true;
  advance(3);
  assert.equal((await list(f))[0]?.keep, "busy");
  await clean(f, "held");
  assert.ok(existsSync(workDir));
  terminal = false;
  await clean(f, "expired");
  assert.ok(!existsSync(workDir));
});

test("a new conversation can share existing bytes only in the same project and protects both owners", async (t) => {
  const f = await fixture(t, echo, 3, undefined, { copies: settings({ removeAfterDays: 7 }) });
  await f.trust();
  const { workDir } = await start(f);
  const other = join(f.root, "other");
  mkdirSync(other);
  await f.trust(other);
  await assert.rejects(
    command(f, {
      type: "create",
      projectDir: other,
      taskId: "bad",
      commandId: "other",
      agentId: "test",
      text: "x",
      copy: { fromTaskId: "t" },
    }),
    /invalid_copy/,
  );
  const b = await start(f, "b", undefined, "t");
  assert.equal(b.workDir, workDir);
  assert.equal((await f.conversation("b")).turns.length, 1);
  assert.equal((await list(f))[0]?.keep, "shared");
  assert.equal((await remove(f)).error, "shared_copy");
  future(t)(9);
  await clean(f);
  assert.ok(existsSync(workDir));
  await command(f, { type: "delete", taskId: "t", commandId: "one-left" });
  assert.ok(existsSync(workDir));
});

for (const action of ["finish", "rollback", "manual", "settle-again"] as const)
  test(`partial pick survives a restart, only undoes its own settlements (${action})`, async (t) => {
    const arm = interruptAfterWrite(t);
    const f = await fixture(t, echo);
    await f.trust();
    const { workDir } = await start(f, "t", "pair");
    const { taskId, turnId, updatedAt } = await start(f, "b", "pair");
    for (const p of ["a", "b", "c"]) write(workDir, p, p);
    write(f.projectDir, "a", "a");
    const put = {
      type: "put_back" as const,
      taskId: "t",
      paths: ["a", "b"],
      commandId: "pick",
      pick: { batchId: "pair", peers: [{ taskId, turnId, updatedAt }] },
    };
    if (action === "finish" || action === "rollback") {
      arm();
      assert.equal((await command(f, put)).status, "failed");
      assert.equal((await f.conversation("b")).task.box, "active");
      await f.reopen();
      assert.equal(
        (
          await command(f, {
            type: "recover",
            projectDir: f.projectDir,
            commandId: "resume",
            direction: action,
          })
        ).status,
        "done",
      );
    } else assert.equal((await command(f, put)).status, "done");
    await f.reopen();
    const { workspace } = (await f.conversation()).task;
    assert.equal(workspace.kind, "copy");
    if (action === "rollback") {
      assert.equal(workspace.lastPutBack, undefined);
      assert.equal((await f.conversation("b")).task.box, "active");
      assert.ok(!existsSync(join(f.projectDir, "b")));
      return;
    }
    const record = workspace.lastPutBack;
    assert.ok(record?.partial);
    assert.equal(record.batchId, "pair");
    assert.equal(record.written, 1);
    assert.deepEqual(record.peers, ["b"]);
    assert.deepEqual(record.settled, ["b"]);
    assert.deepEqual((await command(f, put)).putBack, record);
    const peer = (await f.conversation("b")).task;
    assert.equal(peer.settledByPutBack, record.id);
    assert.equal(peer.settledBy, undefined);
    const batches = await f.send({ type: "settlement_batches" });
    assert.ok(batches.type === "settlement_batches" && !batches.batches.length);
    const unrelated = await f.send({
      type: "undo_settlement",
      commandId: "wrong-kind",
      batchId: record.id,
    });
    assert.ok(unrelated.type === "receipt" && !unrelated.affected?.length);
    assert.equal((await f.conversation("b")).task.box, "settled");
    assert.ok(!existsSync(join(f.projectDir, "c")));
    const manual = action === "manual" || action === "settle-again";
    if (manual) {
      if (action === "manual")
        await command(f, { type: "set_box", taskId: "b", commandId: "active", box: "active" });
      await command(f, { type: "set_box", taskId: "b", commandId: "settled", box: "settled" });
      await f.reopen();
      assert.equal((await f.conversation("b")).task.settledByPutBack, undefined);
    }
    assert.equal(
      (
        await command(f, {
          type: "undo_put_back",
          commandId: "stale",
          taskId: "t",
          putBackId: "wrong",
        })
      ).error,
      "source_changed",
    );
    assert.equal(
      (
        await command(f, {
          type: "undo_put_back",
          commandId: "undo",
          taskId: "t",
          putBackId: record.id,
        })
      ).status,
      "done",
    );
    assert.equal((await f.conversation("b")).task.box, manual ? "settled" : "active");
    assert.equal(read(f.projectDir, "a"), "a");
    assert.ok(!existsSync(join(f.projectDir, "b")));
  });

test("reconnect distinguishes missing volume, moved container, foreign link and original directory", async (t) => {
  const f = await fixture(t, echo);
  await f.trust();
  const { workDir } = await start(f);
  const container = dirname(workDir),
    storage = dirname(container);
  write(workDir, "x", "not in snapshot");
  renameSync(storage, `${storage}.offline`);
  assert.equal((await preview(f)).cause, "offline");
  renameSync(`${storage}.offline`, storage);
  renameSync(container, `${container}.moved`);
  const moved = await preview(f);
  assert.equal(moved.cause, "moved");
  assert.equal(moved.action, "reconnect");
  link(f.projectDir, container);
  assert.equal((await preview(f)).cause, "changed");
  assert.equal((await restore(f, moved.version, "stale")).status, "failed");
  rmSync(container);
  assert.equal((await restore(f, moved.version)).status, "done");
  assert.equal((await preview(f)).cause, "found");
  assert.equal(read(workDir, "x"), "not in snapshot");
  assert.ok(!existsSync(join(f.projectDir, "x")));
});

for (const lost of [true, false])
  test(`snapshot recovery in a fresh directory survives interruption, shared history retained (lost=${lost})`, async (t) => {
    const arm = interruptAfterWrite(t);
    const f = await fixture(t, {
      turns: [[{ op: "write", name: "b", text: "from turn" }], [{ op: "echo" }]],
    });
    const binary = Buffer.from([0, 255, 13, 10]);
    write(f.projectDir, "a", binary);
    await f.trust();
    const { workDir } = await start(f);
    if (lost) {
      await start(f, "other", undefined, "t");
      rmSync(dirname(workDir), { recursive: true });
    } else {
      assert.equal(
        (await command(f, { type: "put_back", taskId: "t", commandId: "put" })).status,
        "done",
      );
      assert.equal((await remove(f)).status, "done");
    }
    await f.reopen();
    const p = await preview(f);
    assert.equal(p.cause, lost ? "lost" : "removed");
    assert.equal(p.action, "snapshot");
    assert.equal(p.files, 2);
    assert.equal(p.tasks, lost ? 2 : 1);
    arm();
    assert.equal((await restore(f, p.version, "first")).status, "failed");
    await f.reopen();
    const next = await preview(f);
    assert.equal(next.cause, "interrupted");
    assert.equal(next.stage, "files");
    assert.notEqual(next.path, workDir);
    assert.equal((await restore(f, p.version, "stale")).status, "failed");
    write(next.path, "a", "external");
    assert.equal((await restore(f, next.version, "foreign")).status, "failed");
    assert.equal(read(next.path, "a"), "external");
    write(next.path, "a", binary);
    assert.equal((await restore(f, next.version)).status, "done");
    await f.reopen();
    const { task, turns } = await f.conversation();
    assert.equal(task.workDir, next.path);
    assert.equal(task.permission, "ask");
    assert.equal(turns.length, 1);
    assert.deepEqual(readFileSync(join(task.workDir, "a")), binary);
    assert.equal(read(task.workDir, "b"), "from turn");
    if (lost) assert.equal((await f.conversation("other")).task.workDir, next.path);
    else
      assert.equal(
        (await command(f, { type: "undo_put_back", taskId: "t", commandId: "undo" })).status,
        "done",
      );
  });

const tag = "Signature: 8a477f597d28d172789f06886806bc55";
async function draft(f: F, draftId?: string) {
  const done = await command(f, {
    type: "prepare_copy",
    commandId: draftId ?? "prepare",
    draftId,
    projectDir: f.projectDir,
  });
  assert.equal(done.status, "done", done.error);
  const base = realpathSync.native(join(f.root, "data", "copies"));
  const entries = readdirSync(base);
  assert.equal(entries.length, 1);
  return join(base, entries[0] as string, "w");
}
for (const change of ["none", "source", "draft"] as const)
  test(`only a byte-identical draft is claimed and edited drafts survive expiration (${change})`, async (t) => {
    const f = await fixture(t, echo);
    write(f.projectDir, "text", "before");
    const advice = {
      icon: "cube",
      place: "copy",
      permission: "all",
      setup: "run",
      copies: { removeAfterDays: 7 },
    };
    write(f.projectDir, "olivercode.json", JSON.stringify(advice));
    await f.trust();
    await assert.rejects(
      command(f, { type: "prepare_copy", commandId: "disabled", projectDir: f.projectDir }),
      /unsupported/,
    );
    const r = await f.send({ type: "project_advice", projectDir: f.projectDir });
    assert.deepEqual(r, { type: "project_advice", advice: { icon: "cube", place: "copy" } });
    await f.engine.updateSettings({ copies: settings({ prepareWhileTyping: true }) });
    const path = await draft(f);
    assert.equal(read(path, "text"), "before");
    assert.deepEqual(await list(f), []);
    if (change !== "none") write(change === "source" ? f.projectDir : path, "text", "edited");
    const next = await start(f);
    assert.equal(next.permission, "ask");
    assert.equal(next.workDir === path, change === "none");
    assert.equal(read(next.workDir, "text"), change === "source" ? "edited" : "before");
    future(t)(1);
    await clean(f);
    assert.equal(existsSync(path), change !== "source");
    if (change === "draft") assert.equal(read(path, "text"), "edited");
  });

test("no project advice before trust, or from invalid files, links or paths instead of icons", async (t) => {
  const f = await fixture(t, echo);
  const advice = async () => {
    const r = await f.send({ type: "project_advice", projectDir: f.projectDir });
    assert.equal(r.type, "project_advice");
    return r.advice;
  };
  await assert.rejects(advice(), /untrusted_project/);
  await f.trust();
  for (const data of ["{", "x".repeat(17000), '{"icon":"file:///tmp/image.png","place":"copy"}']) {
    write(f.projectDir, "olivercode.json", data);
    assert.equal(await advice(), undefined);
  }
  const dir = join(f.projectDir, "olivercode.json");
  rmSync(dir);
  link(f.root, dir);
  assert.equal(await advice(), undefined);
});

async function setupCache(f: F, workDir: string) {
  const cache = join(workDir, ".cache");
  for (const root of [f.projectDir, workDir]) {
    mkdirSync(join(root, ".cache"));
    write(root, ".cache/CACHEDIR.TAG", tag);
    for (const p of ["one", "two"]) write(root, `.cache/${p}`, p);
  }
  write(cache, "only", "private");
  const entry = (await list(f))[0];
  assert.equal(entry?.status, "unsaved");
  assert.ok(entry.cache);
  assert.deepEqual(entry.cache.files, [".cache/one", ".cache/two"]);
  return entry.cache;
}
test("cache deletion is limited to previewed, tagged, identical duplicates and checks the preview version", async (t) => {
  const f = await fixture(t, echo);
  await f.trust();
  const { workDir } = await start(f);
  const { version } = await setupCache(f, workDir);
  const attempt = async (commandId: string) =>
    command(f, { type: "clean_copy_cache", commandId, taskId: "t", version });
  write(f.projectDir, ".cache/two", "different");
  assert.equal((await attempt("mismatch")).error, "source_changed");
  assert.equal(read(workDir, ".cache/one"), "one");
  write(workDir, ".cache/CACHEDIR.TAG", "not a marker");
  assert.equal((await attempt("tag")).error, "source_changed");
  assert.equal((await list(f))[0]?.cache, undefined);
  assert.equal(read(workDir, ".cache/only"), "private");
});

for (const route of ["manual", "force", "age", "delete", "draft", "cache"] as const)
  for (const fault of ["power", "busy", "link"] as const)
    test(`cleanup ${route} stops on ${fault}, verifies identity and resumes after restart`, async (t) => {
      const f = await fixture(t, echo, 3, undefined, {
        copies: settings({ prepareWhileTyping: true, removeAfterDays: 7 }),
      });
      write(f.projectDir, "one", "one");
      write(f.projectDir, "two", "two");
      const outside = join(f.root, "outside");
      mkdirSync(outside);
      write(outside, "two", "do not touch");
      await f.trust();
      const dir = route === "draft" ? await draft(f) : (await start(f)).workDir;
      const cache = route === "cache" ? await setupCache(f, dir) : undefined;
      const target = cache ? join(dir, ".cache") : join(dirname(dir), "discarded");
      if (route === "age" || route === "draft") future(t)(8);
      if (fault === "power") {
        await f.engine.close();
        const exit = spawnSync(
          process.execPath,
          [
            fileURLToPath(new URL("./copies-crash.ts", import.meta.url)),
            f.root,
            gitPath,
            route,
            cache?.version ?? "",
          ],
          { encoding: "utf8" },
        );
        assert.equal(exit.status, 73, exit.stderr);
      } else {
        const unlink = fs.unlink;
        let reached = 0;
        const trap = t.mock.method(fs, "unlink", async (path: Parameters<typeof fs.unlink>[0]) => {
          if (!["one", "two"].includes(basename(String(path)))) return unlink(path);
          reached++;
          if (fault === "busy") throw Object.assign(new Error("busy"), { code: "EBUSY" });
          await unlink(path);

          renameSync(target, `${target}.real`);
          link(outside, target);
        });
        try {
          if (cache)
            assert.equal(
              (
                await command(f, {
                  type: "clean_copy_cache",
                  taskId: "t",
                  version: cache.version,
                  commandId: "cache",
                })
              ).status,
              "failed",
            );
          else if (route === "force")
            assert.equal(
              (
                await command(f, {
                  type: "remove_copy",
                  taskId: "t",
                  commandId: "force",
                  force: true,
                })
              ).status,
              "failed",
            );
          else if (route === "manual") assert.equal((await remove(f)).status, "failed");
          else if (route === "delete")
            await command(f, { type: "delete", commandId: "delete", taskId: "t" });
          else await clean(f);
        } finally {
          trap.mock.restore();
        }
        assert.ok(reached > 0);
      }
      const remaining = fault === "link" ? `${target}.real` : target;
      assert.equal(
        readdirSync(remaining).filter((p) => p === "one" || p === "two").length,
        fault === "busy" ? 2 : 1,
      );
      if (fault === "link") {
        await f.reopen();
        assert.equal(read(outside, "two"), "do not touch");
        assert.ok(existsSync(remaining));
        rmSync(target);
        renameSync(remaining, target);
      }
      await f.reopen();
      if (cache) {
        const next = (await list(f))[0]?.cache;
        assert.ok(next);
        assert.equal(next.files.length, fault === "busy" ? 2 : 1);
        assert.equal(
          (
            await command(f, {
              type: "clean_copy_cache",
              taskId: "t",
              version: next.version,
              commandId: "retry",
            })
          ).status,
          "done",
        );
        assert.equal(read(dir, ".cache/only"), "private");
        assert.equal(read(dir, ".cache/CACHEDIR.TAG"), tag);
        assert.equal(read(f.projectDir, ".cache/two"), "two");
        assert.ok(!existsSync(join(target, "two")));
      } else assert.ok(!existsSync(dirname(dir)));
      assert.equal(read(outside, "two"), "do not touch");
      assert.equal(read(f.projectDir, "one"), "one");
      assert.equal(read(f.projectDir, "two"), "two");
    });

test("a task override follows the last owner of a shared copy, and never follows a different project", async (t) => {
  const temp = temporary(t);
  const projectDir = realpathSync.native(join(temp.root, "project"));
  const f = await fixture(t, echo, 3, temp, {
    copies: settings({ removeAfterDays: 7 }),
    taskSettings: {
      b: {
        projectDir,
        cleanup: { removeAfterDays: 7, removeWithTask: false, keepUnchanged: true },
      },
    },
  });
  await f.trust();
  const { workDir } = await start(f);
  await start(f, "b", undefined, "t");
  await command(f, { type: "delete", taskId: "t", commandId: "first" });
  assert.equal((await list(f))[0]?.taskId, "b");
  assert.equal((await list(f))[0]?.keep, "protected");
  future(t)(8);
  await clean(f);
  assert.ok(existsSync(workDir));
  await f.engine.updateSettings({
    taskSettings: {
      b: { projectDir: join(f.root, "another"), cleanup: settings({ keepUnchanged: true }) },
    },
  });
  await clean(f, "changed");
  assert.ok(!existsSync(workDir));
});

test("after undo, recovery can rebuild the actual version the user kept", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a", text: "discard" },
        { op: "write", name: "b", text: "keep" },
      ],
    ],
  });
  await f.trust();
  write(f.projectDir, "a", "old");
  const task = await start(f);
  const undo = await command(f, {
    type: "undo",
    taskId: "t",
    turnId: task.turnId,
    paths: ["a"],
    commandId: "undo",
  });
  assert.equal(undo.status, "done");
  rmSync(dirname(task.workDir), { recursive: true });
  await f.reopen();
  assert.equal((await restore(f, (await preview(f)).version)).status, "done");
  const { workDir } = (await f.conversation()).task;
  assert.equal(read(workDir, "a"), "old");
  assert.equal(read(workDir, "b"), "keep");
});

test("an interrupted restore never overwrites another program's file, even when starting fresh", async (t) => {
  const arm = interruptAfterWrite(t);
  const f = await fixture(t, echo);
  await f.trust();
  write(f.projectDir, "a", "saved");
  const task = await start(f);
  rmSync(task.workDir, { recursive: true });
  await f.reopen();
  arm();
  assert.equal((await restore(f, (await preview(f)).version)).status, "failed");
  const staged = await preview(f);
  write(staged.path, "a", "not ours");
  const fresh = await command(f, {
    type: "restore_copy",
    taskId: "t",
    commandId: "elsewhere",
    version: staged.version,
    fresh: true,
  });
  assert.equal(fresh.status, "done");
  const { workDir } = (await f.conversation()).task;
  assert.notEqual(workDir, staged.path);
  assert.equal(read(workDir, "a"), "saved");
  assert.equal(read(staged.path, "a"), "not ours");
});

for (const action of ["send", "cancel"] as const)
  test(`${action} during the first draft snapshot leaves only the claimed directory`, async (t) => {
    const f = await fixture(t, echo, 3, undefined, {
      copies: settings({ prepareWhileTyping: true }),
    });
    await f.trust();
    write(f.projectDir, "a", "one");
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const take = Snapshots.prototype.take;
    let pause = true;
    t.mock.method(
      Snapshots.prototype,
      "take",
      async function (this: Snapshots, ...args: Parameters<typeof take>) {
        if (pause) {
          pause = false;
          entered.resolve();
          await release.promise;
        }
        return take.apply(this, args);
      },
    );
    const draftId = crypto.randomUUID();
    const warming = command(f, {
      type: "prepare_copy",
      projectDir: f.projectDir,
      commandId: "early",
      draftId: action === "cancel" ? draftId : undefined,
    });
    await entered.promise;
    if (action === "cancel") {
      const cancelled = cancelDraft(f, draftId);
      release.resolve();
      assert.equal((await cancelled).status, "done");
      assert.equal((await warming).status, "failed");
      assert.deepEqual(readdirSync(join(f.root, "data", "copies")), []);
      assert.equal(read(f.projectDir, "a"), "one");
      return;
    }
    const sent = start(f);
    release.resolve();
    const [prepared, task] = await Promise.all([warming, sent]);
    assert.equal(prepared.status, "done");
    assert.deepEqual(readdirSync(dirname(dirname(task.workDir))), [
      basename(dirname(task.workDir)),
    ]);
  });

const cancelDraft = (f: F, draftId: string) =>
  command(f, { type: "cancel_prepare_copy", draftId, commandId: crypto.randomUUID() });

test("an existing copy rejects setup, branch, draft and batch requests before enqueueing", async (t) => {
  const setup: string[] = [];
  const f = await fixture(t, echo, 3, undefined, {
    setupCopy: async (task) => {
      setup.push(task.workDir);
    },
  });
  await f.trust();
  await start(f);
  const create = (copy: Extract<Command, { type: "create" }>["copy"], batchId?: string) =>
    command(f, {
      type: "create",
      commandId: crypto.randomUUID(),
      projectDir: f.projectDir,
      taskId: "bad",
      agentId: "test",
      text: "这条不能启动",
      copy,
      batchId,
    });
  const setupPlanId = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  for (const extra of [{ setupPlanId }, { base: "main" }, { draftId }])
    await assert.rejects(create({ fromTaskId: "t", ...extra }), /invalid_copy/);
  await assert.rejects(create({ fromTaskId: "t" }, "batch"), /invalid_copy/);
  await assert.rejects(create({ draftId, base: "main" }), /invalid_copy/);
  await assert.rejects(create({ setupPlanId }, "batch"), /unsupported/);
  const tasks = await f.send({ type: "tasks" });
  assert.ok(tasks.type === "tasks" && tasks.tasks.length === 1);
  assert.deepEqual(setup, []);
});

test("only the active draft can be claimed, late cancellation cannot remove the queued task or run setup twice", async (t) => {
  const setup: string[] = [];
  const setupPlanId = crypto.randomUUID();
  const f = await fixture(t, echo, 3, undefined, {
    copies: settings({ prepareWhileTyping: true }),
    setupCopy: async (task, id) => {
      assert.equal(id, setupPlanId);
      setup.push(task.workDir);
    },
  });
  await f.trust();
  const old = crypto.randomUUID();
  const stale = await draft(f, old);
  await cancelDraft(f, old);
  assert.ok(!existsSync(dirname(stale)));
  const draftId = crypto.randomUUID();
  const dir = await draft(f, draftId);
  await cancelDraft(f, old);
  assert.ok(existsSync(dir));
  assert.deepEqual(setup, []);
  const other = await start(f, "other");
  assert.notEqual(other.workDir, dir);
  await command(f, {
    type: "create",
    commandId: "adopt",
    agentId: "test",
    taskId: "t",
    projectDir: f.projectDir,
    text: "认领",
    copy: { draftId, setupPlanId },
  });
  await cancelDraft(f, draftId);
  const task = (await f.wait("completed")).task;
  assert.equal(task.workDir, dir);
  assert.ok(existsSync(dir));
  assert.deepEqual(setup, [dir]);
});

test("a cancelled draft with user edits stays on disk but never returns to the next composer", async (t) => {
  const f = await fixture(t, echo, 3, undefined, {
    copies: settings({ prepareWhileTyping: true }),
  });
  await f.trust();
  write(f.projectDir, "a", "before");
  const draftId = crypto.randomUUID();
  const dir = await draft(f, draftId);
  write(dir, "a", "user");
  await cancelDraft(f, draftId);
  assert.equal(read(dir, "a"), "user");
  // Even if the source catches up and would now pass byte verification.
  write(f.projectDir, "a", "user");
  await command(f, {
    type: "create",
    commandId: "stale",
    agentId: "test",
    taskId: "t",
    projectDir: f.projectDir,
    text: "新任务",
    copy: { draftId },
  });
  assert.notEqual((await f.wait("completed")).task.workDir, dir);
  await f.reopen();
  assert.equal(read(dir, "a"), "user");
});

test("a restart expires clean composer copies without changing the version 8 schema", async (t) => {
  const f = await fixture(t, echo, 3, undefined, {
    copies: settings({ prepareWhileTyping: true }),
  });
  await f.trust();
  const dir = await draft(f, crypto.randomUUID());
  const version = () => {
    const db = new DatabaseSync(join(f.root, "data", "engine.sqlite"), { readOnly: true });
    try {
      return db.prepare("PRAGMA user_version").get()?.user_version;
    } finally {
      db.close();
    }
  };
  assert.equal(version(), 8);
  await f.reopen();
  assert.ok(!existsSync(dirname(dir)));
  assert.equal(version(), 8);
});

test("a running helper holds its parent's copy through manual and automatic cleanup", async (t) => {
  const temp = temporary(t);
  const f = await fixture(t, echo, 3, temp, {
    copies: settings({ removeAfterDays: 7 }),
    mcp: {
      command: process.execPath,
      script: fileURLToPath(new URL("../../mcp/src/bridge.ts", import.meta.url)),
    },
    agents: new Map([
      [
        "test",
        testingAgent(join(temp.root, "parent"), {
          mcp: true,
          turns: [[{ op: "mcp", name: "delegate", args: { task: "整理", ai: "other" } }]],
        }),
      ],
      [
        "other",
        testingAgent(join(temp.root, "other"), {
          agentId: "other",
          mcp: true,
          turns: [[{ op: "hang" }]],
        }),
      ],
    ]),
  });
  await f.trust();
  await command(f, {
    type: "create",
    taskId: "t",
    commandId: "create",
    agentId: "test",
    projectDir: f.projectDir,
    copy: {},
    text: "开始",
  });
  const gate = (await f.wait("awaiting_approval")).entries.find((e) => e.kind === "approval");
  assert.ok(gate?.kind === "approval" && gate.approval.scope);
  await command(f, {
    type: "approve",
    taskId: "t",
    commandId: "approve",
    optionId: "once",
    requestId: gate.approval.requestId,
  });
  const { workDir } = (await f.wait("completed")).task;
  const tasks = await f.send({ type: "tasks" });
  assert.equal(tasks.type, "tasks");
  const child = tasks.tasks.find((t) => t.delegate);
  assert.ok(child && child.workDir === workDir);
  await f.wait("running", child.taskId);
  assert.equal((await list(f))[0]?.keep, "busy");
  assert.equal((await remove(f)).error, "project_busy");
  future(t)(8);
  await clean(f);
  assert.ok(existsSync(workDir));
  await command(f, { type: "stop", taskId: "t", commandId: "stop" });
  await f.wait("stopped", child.taskId);
});
