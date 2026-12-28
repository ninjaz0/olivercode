import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSettings, type Command, type Task } from "@olivercode/contracts";
import { type SnapshotOptions, Snapshots } from "@olivercode/snapshots";
import { Copies } from "../src/copies.ts";
import { pathKey } from "../src/paths.ts";
import { sqlite } from "../src/store.ts";
import { fixture, gitPath, temporary } from "./fixture.ts";

type Fixture = Awaited<ReturnType<typeof fixture>>;
// Copying and starting the adapter takes seconds on a busy Windows machine.
const SLOW = { timeout: 20_000 };
function create(f: Fixture, taskId = "t", base?: string) {
  return f.send({
    type: "create",
    taskId,
    commandId: `create-${taskId}`,
    projectDir: f.projectDir,
    agentId: "test",
    text: "一起改",
    copy: { base },
  });
}
async function completed(f: Fixture, taskId = "t") {
  const result = await new Promise<Task>((resolve, reject) => {
    const off = f.engine.subscribe((event) => {
      if (event.type !== "task" || event.task.taskId !== taskId) return;
      check(event.task);
    });
    const check = (t: Task) => {
      if (t.state === "failed") {
        off();
        reject(new Error(t.reason));
      }
      if (t.state === "completed") {
        off();
        resolve(t);
      }
    };
    f.conversation(taskId).then((c) => check(c.task), reject);
  });
  assert.ok(result.workspace.kind === "copy" && result.workspace.state === "ready");
  return result;
}
type Transfer = Extract<Command, { type: "put_back" | "undo_put_back" | "remove_copy" }>;
async function transfer(
  f: Fixture,
  type: Transfer["type"],
  commandId: string,
  extra: { paths?: string[]; overwrite?: string[]; force?: boolean; taskId?: string } = {},
) {
  const response = await f.send({ type, taskId: "t", commandId, ...extra });
  assert.equal(response.type, "receipt");
  return response;
}
const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const write = (dir: string, file: string, data: string | Buffer) =>
  writeFileSync(join(dir, file), data);
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    gitPath,
    [
      "-c",
      "commit.gpgSign=false",
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "user.name=Test",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      },
    },
  ).trim();
}
function repo(dir: string) {
  git(dir, "init", "-q", "--initial-branch=main");
  write(dir, "a", "committed\n");
  write(dir, "deleted", "old");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "start");
}

test("independent copy, full history, conflict-first selection, incremental put back and undo after removal", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a", text: "A" },
        { op: "write", name: "b", text: "B" },
      ],
    ],
  });
  const project = f.projectDir;
  write(project, "a", "a");
  write(project, ".gitignore", "*.tmp\n");
  write(project, "ignore.tmp", "omit");
  mkdirSync(join(project, "node_modules"));
  mkdirSync(join(project, "empty"));
  await f.trust();
  const options = await f.send({ type: "copy_options", projectDir: project });
  assert.ok(options.type === "copy_options" && options.available && !options.git);
  await create(f);
  const { workDir, workspace, turnId } = await completed(f);
  assert.ok(workspace.kind === "copy" && workspace.method === "files");
  assert.deepEqual(workspace.leftOut, ["ignore.tmp", "node_modules"]);
  assert.equal(existsSync(join(workDir, "ignore.tmp")), false);
  assert.ok(existsSync(join(workDir, "empty")));
  assert.equal(read(project, "a"), "a");
  assert.equal(read(workDir, "a"), "A");
  const changes = await f.send({ type: "task_changes", taskId: "t" });
  assert.ok(changes.type === "task_changes" && changes.changes.length === 2);
  assert.equal((await transfer(f, "remove_copy", "dirty")).error, "unsaved_copy");
  write(project, "a", "manual");
  const preview = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(preview.type === "put_back_preview");
  assert.deepEqual(
    preview.files.map((c) => [c.change.path, c.conflict]),
    [
      ["a", true],
      ["b", false],
    ],
  );
  assert.deepEqual((await transfer(f, "put_back", "conflict")).conflicts, ["a"]);
  assert.ok(!existsSync(join(project, "b")));
  assert.equal((await transfer(f, "put_back", "part", { paths: ["b"] })).status, "done");
  assert.equal(read(project, "a"), "manual");
  assert.equal((await transfer(f, "put_back", "write", { overwrite: ["a"] })).status, "done");
  assert.equal(read(project, "a"), "A");
  write(workDir, "a", "a");
  assert.equal((await transfer(f, "put_back", "again")).status, "done");
  assert.equal(read(project, "a"), "a");
  await f.reopen();
  const list = await f.send({ type: "copies" });
  assert.ok(list.type === "copies" && list.copies[0]?.unsaved === false && list.copies[0]?.bytes);
  assert.equal((await transfer(f, "remove_copy", "remove")).status, "done");
  assert.ok(!existsSync(workDir));
  await assert.rejects(
    f.send({ type: "send", commandId: "send", taskId: "t", text: "接着改" }),
    /copy_removed/,
  );
  const diff = await f.send({ type: "diff", taskId: "t", turnId, path: "a" });
  assert.ok(diff.type === "diff" && diff.before === "a" && diff.after === "A");
  for (const id of ["1", "2", "3"])
    assert.equal((await transfer(f, "undo_put_back", `back${id}`)).status, "done");
  assert.equal(read(project, "a"), "manual");
  assert.ok(!existsSync(join(project, "b")));
});

test("real Git worktrees copy dirty bytes and local branches without checkout, hooks or changes to original index, config, branch or stash", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }], [{ op: "echo" }]] });
  const p = f.projectDir;
  repo(p);
  git(p, "branch", "from-base");
  write(p, "a", "staged\n");
  git(p, "add", "a");
  write(p, "a", "dirty\r\n");
  rmSync(join(p, "deleted"));
  write(p, "new", Buffer.from([0, 255, 2]));
  write(p, ".gitattributes", "* text eol=lf filter=tripwire\n");
  const hook = join(p, ".git", "hooks", "post-checkout");
  writeFileSync(hook, '#!/bin/sh\necho invoked > "$GIT_DIR/ran"\nexit 1\n', { mode: 0o755 });
  write(
    p,
    ".git/config",
    read(p, ".git/config") +
      '\n[core]\n autocrlf = true\n[filter "tripwire"]\n smudge = false\n clean = false\n required = true\n',
  );
  const state = () => [
    readFileSync(join(p, ".git", "index")),
    read(p, ".git/config"),
    read(p, ".git/HEAD"),
    git(p, "stash", "list"),
  ];
  const initial = state();
  await f.trust();
  const options = await f.send({ type: "copy_options", projectDir: p });
  assert.ok(
    options.type === "copy_options" &&
      options.git &&
      options.available &&
      options.current === "main",
  );
  assert.deepEqual(options.branches, ["from-base", "main"]);
  await Promise.all([create(f), create(f, "base", "from-base")]);
  const [dirty, base] = await Promise.all([completed(f), completed(f, "base")]);
  assert.ok(
    dirty.workspace.kind === "copy" &&
      dirty.workspace.method === "worktree" &&
      dirty.workspace.branch?.startsWith("olivercode/"),
  );
  assert.ok(dirty.workspace.branch);
  assert.equal(git(dirty.workDir, "branch", "--show-current"), dirty.workspace.branch);
  assert.equal(read(dirty.workDir, "a"), "dirty\r\n");
  assert.equal(read(base.workDir, "a"), "committed\n");
  assert.equal(read(base.workDir, "deleted"), "old");
  assert.ok(!existsSync(join(dirty.workDir, "deleted")));
  assert.deepEqual(readFileSync(join(dirty.workDir, "new")), Buffer.from([0, 255, 2]));
  assert.ok(!existsSync(join(base.workDir, "new")));
  write(dirty.workDir, "a", "next\r\n");
  assert.equal((await transfer(f, "put_back", "write")).status, "done");
  assert.equal(read(p, "a"), "next\r\n");
  assert.equal((await transfer(f, "remove_copy", "delete")).status, "done");
  assert.equal(git(p, "branch", "--list", dirty.workspace.branch), "");
  assert.ok(base.workspace.kind === "copy" && base.workspace.branch);
  git(base.workDir, "commit", "--allow-empty", "-qm", "private");
  assert.equal(
    (await transfer(f, "remove_copy", "protect", { taskId: "base" })).error,
    "unsaved_copy",
  );
  assert.equal(
    (await transfer(f, "remove_copy", "force", { taskId: "base", force: true })).status,
    "done",
  );
  assert.ok(git(p, "branch", "--list", base.workspace.branch).includes(base.workspace.branch));
  assert.deepEqual(state(), initial);
});

test("copy undo and redo, relocation of the original, and revocation of inherited trust", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "write", name: "a", text: "A" }]] });
  await f.trust();
  await create(f);
  const { workDir, turnId, projectDir } = await completed(f);
  assert.equal(await f.engine.copyOwner(workDir), projectDir);
  await assert.rejects(f.trust(workDir), /overlapping_data/);
  await f.send({ type: "undo", taskId: "t", turnId, commandId: "u" });
  assert.ok(!existsSync(join(workDir, "a")));
  await f.send({ type: "redo", taskId: "t", turnId, commandId: "r" });
  assert.equal(read(workDir, "a"), "A");
  await transfer(f, "put_back", "p");
  const target = join(f.root, "移动后");
  renameSync(projectDir, target);
  await f.reopen();
  assert.equal((await f.conversation()).task.folderMissing, true);
  await f.trust(target);
  const relocate = await f.send({
    type: "relocate",
    scope: "folder",
    projectDir: target,
    taskId: "t",
    commandId: "move",
  });
  assert.ok(relocate.type === "receipt" && relocate.status === "done");
  assert.equal((await f.conversation()).task.workDir, workDir);
  assert.equal((await transfer(f, "undo_put_back", "back")).status, "done");
  assert.ok(!existsSync(join(target, "a")));
  await f.send({ type: "untrust", projectDir: target, commandId: "off" });
  assert.equal(await f.engine.copyOwner(workDir), undefined);
  await assert.rejects(f.send({ type: "task_changes", taskId: "t" }), /untrusted_project/);
  await assert.rejects(
    f.send({ type: "send", taskId: "t", text: "继续", commandId: "again" }),
    /untrusted_project/,
  );
});

for (const withGit of [true, false])
  test(`seeded byte-for-byte put back and undo with Git = ${withGit}`, async (t) => {
    const f = await fixture(t, { turns: [[{ op: "echo" }]] });
    const p = f.projectDir;
    if (withGit) repo(p);
    let seed = 0x583a;
    const random = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed;
    };
    const bytes = () => Buffer.from(Array.from({ length: random() % 1024 }, () => random() >>> 24));
    const before = new Map<string, Buffer>();
    for (let i = 0; i < 40; i++) {
      const name = `报告 ${i}.dat`;
      const data = bytes();
      write(p, name, data);
      before.set(name, data);
    }
    write(p, "CaseFile", "rename");
    await f.trust();
    await create(f);
    const { workDir } = await completed(f);
    const after = new Map(before);
    for (const [name] of before) {
      const choice = random() % 4;
      if (choice === 0) {
        rmSync(join(workDir, name));
        after.delete(name);
      }
      if (choice === 1) {
        const data = bytes();
        write(workDir, name, data);
        after.set(name, data);
      }
      if (choice === 2) {
        const newName = `新${name}`;
        renameSync(join(workDir, name), join(workDir, newName));
        const data = after.get(name);
        assert.ok(data);
        after.set(newName, data);
        after.delete(name);
      }
    }
    for (let i = 0; i < 10; i++) {
      const data = bytes(),
        name = `加${i}.bin`;
      write(workDir, name, data);
      after.set(name, data);
    }
    renameSync(join(workDir, "CaseFile"), join(workDir, "casefile"));
    const check = (target: typeof before, name: string) => {
      const names = readdirSync(p);
      assert.ok(names.includes(name));
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        if (target.has(path)) assert.deepEqual(readFileSync(join(p, path)), target.get(path));
        else assert.ok(!existsSync(join(p, path)));
      }
    };
    assert.equal((await transfer(f, "put_back", "put")).status, "done");
    check(after, "casefile");
    assert.equal((await transfer(f, "undo_put_back", "undo")).status, "done");
    check(before, "CaseFile");
  });

for (const action of ["put_back", "undo_put_back", "undo"] as const)
  for (const direction of ["finish", "rollback"] as const)
    test(`restart after interruption of ${action} and ${direction} the journal`, async (t) => {
      const open = Snapshots.open.bind(Snapshots);
      let crash = false;
      t.mock.method(Snapshots, "open", (options: SnapshotOptions) =>
        open({
          ...options,
          afterFile() {
            if (crash) {
              crash = false;
              throw new Error("power loss");
            }
          },
        }),
      );
      const f = await fixture(t, {
        turns: [
          [
            { op: "write", name: "a", text: "A" },
            { op: "write", name: "b", text: "B" },
          ],
        ],
      });
      write(f.projectDir, "a", "a");
      write(f.projectDir, "b", "b");
      await f.trust();
      await create(f);
      const task = await completed(f);
      if (action === "undo_put_back") await transfer(f, "put_back", "place");
      crash = true;
      const result =
        action === "undo"
          ? await f.send({ type: action, turnId: task.turnId, taskId: "t", commandId: "undo" })
          : await transfer(f, action, "interrupted");
      assert.ok(result.type === "receipt" && result.status === "failed");
      await f.reopen();
      const project = await f.send({ type: "project", projectDir: f.projectDir });
      assert.ok(project.type === "project" && project.recoveryPending);
      assert.equal(
        (await transfer(f, "remove_copy", "pending", { force: true })).error,
        "recovery_pending",
      );
      const recovery = await f.send({
        type: "recover",
        direction,
        projectDir: f.projectDir,
        commandId: "recover",
      });
      assert.ok(recovery.type === "receipt" && recovery.status === "done");
      const updated = await f.conversation();
      assert.ok(updated.task.workspace.kind === "copy");
      const upper = (action === "put_back") === (direction === "finish");
      for (const file of ["a", "b"])
        assert.equal(
          read(action === "undo" ? task.workDir : f.projectDir, file),
          upper ? file.toUpperCase() : file,
        );
      if (action === "undo") assert.equal(updated.turns[0]?.undone, direction === "finish");
      else assert.equal(updated.task.workspace.canUndoPutBack, upper);
      await f.reopen();
      const status = await f.send({ type: "project", projectDir: f.projectDir });
      assert.ok(status.type === "project" && !status.recoveryPending);
    });

test("ignore rules, modified files, missing owner marker and a replacement link prohibit automatic removal", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }], [{ op: "echo" }], [{ op: "echo" }]] });
  const dir = join(f.root, "custom");
  const settings = AppSettings.parse({ copies: { dir, removeAfterDays: 7 } }).copies;
  await f.engine.updateSettings({ copies: settings });
  await f.trust();
  const one = async (id: string) => {
    await create(f, id);
    return (await completed(f, id)).workDir;
  };
  const clean = await one("clean");
  const dirty = await one("dirty");
  const masked = await one("masked");
  assert.equal(dirname(dirname(clean)), realpathSync.native(dir));
  mkdirSync(join(dirty, "node_modules"));
  write(join(dirty, "node_modules"), "manual", "save");
  write(dirname(masked), ".olivercode", "replaced");
  const future = Date.now() + 8 * 86400000;
  t.mock.method(Date, "now", () => future);
  await f.send({ type: "cleanup", commandId: "expire" });
  assert.equal(existsSync(clean), false);
  assert.equal(read(join(dirty, "node_modules"), "manual"), "save");
  assert.equal(
    (await transfer(f, "remove_copy", "force", { taskId: "masked", force: true })).status,
    "failed",
  );
  assert.ok(existsSync(masked));
  const external = join(f.root, "external");
  mkdirSync(external);
  write(external, "manual", "retain");
  renameSync(dirty, `${dirty}-orig`);
  symlinkSync(external, dirty, process.platform === "win32" ? "junction" : "dir");
  assert.equal(
    (await transfer(f, "remove_copy", "link", { taskId: "dirty", force: true })).status,
    "failed",
  );
  assert.equal(read(external, "manual"), "retain");
  assert.equal(await f.engine.copyOwner(dirty), undefined);
});

test("a copy and an original run concurrently but a busy original blocks put back", async (t) => {
  const f = await fixture(t, {
    turns: [[{ op: "permission" }], [{ op: "write", name: "a", text: "A" }]],
  });
  await f.trust();
  await f.create("original");
  await f.wait("awaiting_approval", "original");
  await create(f);
  const copy = await completed(f);
  assert.equal(read(copy.workDir, "a"), "A");
  assert.equal((await transfer(f, "put_back", "busy")).error, "project_busy");
  await assert.rejects(
    f.send({ type: "untrust", commandId: "off", projectDir: f.projectDir }),
    /project_busy/,
  );
  await f.send({ type: "stop", taskId: "original", commandId: "stop" });
  assert.equal((await transfer(f, "put_back", "retry")).status, "done");
});

test("cleanup after deleting the task preserves an unreturned copy with its private baseline", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "write", name: "a", text: "A" }]] });
  await f.trust();
  await create(f);
  const task = await completed(f);
  await f.send({ type: "delete", taskId: "t", commandId: "del" });
  await f.reopen();
  const list = await f.send({ type: "copies" });
  assert.ok(list.type === "copies" && list.copies[0]?.unsaved);
  assert.equal((await transfer(f, "put_back", "place")).status, "done");
  assert.equal(read(f.projectDir, "a"), "A");
  await f.send({ type: "cleanup", commandId: "clean" });
  assert.ok(!existsSync(task.workDir));
});

test("a parent swapped to a junction or symlink during put back is never traversed", async (t) => {
  const open = Snapshots.open.bind(Snapshots);
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  const outside = join(f.root, "external");
  const dir = join(f.projectDir, "folder");
  mkdirSync(outside);
  mkdirSync(dir);
  write(outside, "b", "unrelated");
  write(dir, "b", "b");
  write(f.projectDir, "a", "a");
  let fault = true;
  t.mock.method(Snapshots, "open", (options: SnapshotOptions) =>
    open({
      ...options,
      afterFile() {
        if (!fault) return;
        fault = false;
        renameSync(dir, `${dir}-saved`);
        symlinkSync(outside, dir, process.platform === "win32" ? "junction" : "dir");
      },
    }),
  );
  await f.trust();
  await create(f);
  const { workDir } = await completed(f);
  write(workDir, "a", "A");
  write(workDir, "folder/b", "B");
  assert.equal((await transfer(f, "put_back", "place")).status, "failed");
  assert.equal(read(outside, "b"), "unrelated");
  rmSync(dir);
  renameSync(`${dir}-saved`, dir);
  const back = await f.send({
    type: "recover",
    direction: "rollback",
    projectDir: f.projectDir,
    commandId: "recover",
  });
  assert.ok(back.type === "receipt" && back.status === "done");
  assert.equal(read(dir, "b"), "b");
  assert.equal(read(f.projectDir, "a"), "a");
});

test("copy options reject unsupported roots and large files, and keep POSIX read-only files", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  await f.trust();
  const options = async () => f.send({ type: "copy_options", projectDir: f.projectDir });
  await f.engine.updateSettings({
    copies: AppSettings.parse({ copies: { dir: join(f.projectDir, "nested") } }).copies,
  });
  const nested = await options();
  assert.ok(nested.type === "copy_options" && !nested.available);
  assert.ok(!existsSync(join(f.projectDir, "nested")));
  await f.engine.updateSettings({ copies: AppSettings.parse({}).copies, maxFileBytes: 16 });
  write(f.projectDir, "a", "too large for this limit");
  const large = await options();
  assert.ok(large.type === "copy_options" && large.reason === "too_large");
  write(f.projectDir, "a", "read");
  chmodSync(join(f.projectDir, "a"), 0o444);
  await create(f);
  assert.equal(read((await completed(f)).workDir, "a"), "read");
});

test("a moved Git original repairs only this copy's pointer, paused operations and foreign registrations survive", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  repo(f.projectDir);
  const neighbor = join(f.root, "foreign");
  git(f.projectDir, "worktree", "add", "--quiet", "-b", "other", neighbor, "main");
  write(neighbor, "distinct", "retain");
  const foreignPointer = read(neighbor, ".git");
  await f.trust();
  await create(f);
  const { workDir, projectDir } = await completed(f);
  const own = read(workDir, ".git");
  // Git hides .git on Windows, where opening a hidden file with "w" is refused.
  rmSync(join(workDir, ".git"));
  write(workDir, ".git", foreignPointer);
  assert.equal((await transfer(f, "remove_copy", "wrong", { force: true })).status, "failed");
  assert.equal(read(neighbor, "distinct"), "retain");
  write(workDir, ".git", own);
  const moved = join(f.root, "new");
  renameSync(projectDir, moved);
  await f.reopen();
  await f.trust(moved);
  const result = await f.send({
    type: "relocate",
    scope: "folder",
    taskId: "t",
    projectDir: moved,
    commandId: "move",
  });
  assert.ok(result.type === "receipt" && result.status === "done");
  assert.equal(git(workDir, "rev-parse", "HEAD"), git(moved, "rev-parse", "HEAD"));
  assert.equal(read(neighbor, ".git"), foreignPointer);
  const admin = git(workDir, "rev-parse", "--absolute-git-dir");
  for (const state of [
    "BISECT_START",
    "MERGE_AUTOSTASH",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "rebase-apply",
  ]) {
    write(admin, state, "paused");
    assert.equal((await transfer(f, "remove_copy", state)).error, "unsaved_copy");
    assert.ok(existsSync(workDir));
    rmSync(join(admin, state));
  }
  assert.equal((await transfer(f, "remove_copy", "remove")).status, "done");
  assert.equal(read(neighbor, "distinct"), "retain");
  assert.equal(read(neighbor, ".git"), foreignPointer);
});

test("cancelled copy preparation never publishes ready or starts a turn", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "write", name: "unexpected", text: "ran" }]] });
  repo(f.projectDir);
  for (let i = 0; i < 64; i++) write(f.projectDir, String(i), "bytes");
  await f.trust();
  let stop: ReturnType<typeof f.send> | undefined;
  let ready = false;
  const unsubscribe = f.engine.subscribe((event) => {
    if (
      event.type === "task" &&
      event.task.workspace.kind === "copy" &&
      event.task.workspace.state === "ready"
    )
      ready = true;
    if (event.type === "snapshot_progress" && event.progress.files && !stop)
      stop = f.send({ type: "stop", taskId: "t", commandId: "abort" });
  });
  await create(f);
  const { task } = await f.wait("stopped");
  await stop;
  unsubscribe();
  assert.equal(ready, false);
  assert.equal(existsSync(task.workDir), false);
  assert.equal(git(f.projectDir, "branch", "--list", "olivercode/*"), "");
  assert.equal(git(f.projectDir, "worktree", "list", "--porcelain").split("worktree ").length, 2);
  await f.reopen();
  const copies = await f.send({ type: "copies" });
  assert.ok(copies.type === "copies" && !copies.copies.length);
});

test("unsupported Git states never mutate the project; unborn branch uses plain files", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  git(f.projectDir, "init", "-q", "--initial-branch=main");
  write(f.projectDir, "new", "uncommitted");
  await f.trust();
  await create(f);
  const copy = await completed(f);
  assert.ok(copy.workspace.kind === "copy" && copy.workspace.method === "files");
  assert.equal(read(copy.workDir, "new"), "uncommitted");
  assert.equal(existsSync(join(copy.workDir, ".git")), false);
  const options = () => f.send({ type: "copy_options", projectDir: f.projectDir });
  write(f.projectDir, ".git/MERGE_HEAD", "busy");
  const paused = await options();
  assert.ok(paused.type === "copy_options" && !paused.available && paused.reason === "unsupported");
  rmSync(join(f.projectDir, ".git", "MERGE_HEAD"));
  git(f.projectDir, "add", "new");
  git(f.projectDir, "commit", "-qm", "start");
  git(
    f.projectDir,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${git(f.projectDir, "rev-parse", "HEAD")},sub`,
  );
  const sub = await options();
  assert.ok(sub.type === "copy_options" && !sub.available);
  const bare = join(f.root, "bare");
  mkdirSync(bare);
  git(bare, "init", "-q", "--bare");
  await f.trust(bare);
  const blocked = await f.send({ type: "copy_options", projectDir: bare });
  assert.ok(blocked.type === "copy_options" && !blocked.available);
});

test("latest manual edits conflict with undo put back, and identical content is a no-op", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "write", name: "a", text: "A" },
        { op: "write", name: "b", text: "B" },
      ],
    ],
  });
  await f.trust();
  await create(f);
  await completed(f);
  write(f.projectDir, "a", "A");
  const view = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(view.type === "put_back_preview" && view.files[0]?.same && !view.files[0]?.conflict);
  await transfer(f, "put_back", "write");
  write(f.projectDir, "b", "user");
  assert.deepEqual((await transfer(f, "undo_put_back", "back")).conflicts, ["b"]);
  assert.equal(read(f.projectDir, "b"), "user");
  assert.equal(
    (await transfer(f, "undo_put_back", "confirmed", { overwrite: ["b"] })).status,
    "done",
  );
  assert.equal(read(f.projectDir, "a"), "A");
  assert.equal(existsSync(join(f.projectDir, "b")), false);
});

test("real process exit while materializing a worktree cleans only its registered copy at restart", async (t) => {
  const tmp = temporary(t);
  const dir = join(tmp.root, "project");
  repo(dir);
  const neighbor = join(tmp.root, "neighbor");
  git(dir, "worktree", "add", "-q", "-b", "neighbor", neighbor, "main");
  write(neighbor, "private", "untracked");
  const exit = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./copies-crash.ts", import.meta.url)), tmp.root, gitPath],
    { encoding: "utf8" },
  );
  assert.equal(exit.status, 73, exit.stderr);
  assert.ok(git(dir, "branch", "--list", "olivercode/*"));
  const f = await fixture(t, { turns: [] }, 3, tmp);
  const { task } = await f.conversation();
  assert.equal(task.state, "interrupted");
  assert.ok(task.workspace.kind === "copy" && task.workspace.state === "removed");
  assert.ok(!existsSync(dirname(task.workDir)));
  assert.equal(git(dir, "branch", "--list", "olivercode/*"), "");
  assert.equal(read(neighbor, "private"), "untracked");
});

test("restart resumes a registered worktree removal after the private directory was renamed", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  repo(f.projectDir);
  await f.trust();
  await create(f);
  const { workDir } = await completed(f);
  await f.engine.close();
  const db = sqlite(join(f.root, "data", "engine.sqlite"), () => {});
  try {
    const [row] = db.all("copies");
    assert.ok(row);
    db.transaction(() =>
      db.put("copies", pathKey(workDir), { ...row, removing: true }, row.taskId),
    );
  } finally {
    db.close();
  }
  renameSync(workDir, join(dirname(workDir), "discarded"));
  await f.reopen();
  const { workspace } = (await f.conversation()).task;
  assert.ok(workspace.kind === "copy" && workspace.state === "removed");
  assert.ok(!existsSync(dirname(workDir)));
  assert.equal(git(f.projectDir, "branch", "--list", "olivercode/*"), "");
});

test("new nested directories disappear on undo, unrelated empty directories survive", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  mkdirSync(join(f.projectDir, "empty"));
  await f.trust();
  await create(f);
  const { workDir } = await completed(f);
  mkdirSync(join(workDir, "empty", "deep", "more"), { recursive: true });
  write(workDir, "empty/deep/more/new", "new");
  assert.equal((await transfer(f, "put_back", "put")).status, "done");
  assert.equal(read(f.projectDir, "empty/deep/more/new"), "new");
  assert.equal((await transfer(f, "undo_put_back", "back")).status, "done");
  assert.deepEqual(readdirSync(join(f.projectDir, "empty")), []);
});

test("stopping a queued copy retires its intent without leaving a directory", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "permission" }]] }, 1);
  await f.trust();
  await f.create("busy");
  await f.wait("awaiting_approval", "busy");
  await create(f);
  await f.send({ type: "stop", commandId: "cancel", taskId: "t" });
  const { task } = await f.wait("stopped");
  assert.ok(task.workspace.kind === "copy" && task.workspace.state === "removed");
  assert.ok(!existsSync(dirname(task.workDir)));
});

test("a newly recreated branch with the same name and original tip is never removed", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  repo(f.projectDir);
  await f.trust();
  await create(f);
  const { workDir, workspace } = await completed(f);
  assert.ok(workspace.kind === "copy" && workspace.branch);
  const name = workspace.branch;
  git(workDir, "branch", "-m", "user-owned");
  git(f.projectDir, "branch", name, "main");
  assert.equal((await transfer(f, "remove_copy", "force", { force: true })).status, "done");
  assert.equal(git(f.projectDir, "rev-parse", name), git(f.projectDir, "rev-parse", "main"));
  assert.equal(
    git(f.projectDir, "rev-parse", "user-owned"),
    git(f.projectDir, "rev-parse", "main"),
  );
});

test("repeated preview keeps already applied edits visible and detects divergent originals", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "write", name: "a", text: "A" }]] });
  write(f.projectDir, "a", "a");
  await f.trust();
  await create(f);
  await completed(f);
  await transfer(f, "put_back", "put");
  const same = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(same.type === "put_back_preview" && same.files[0]?.same);
  write(f.projectDir, "a", "manual");
  const changed = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(changed.type === "put_back_preview" && changed.files[0]?.conflict);
  assert.deepEqual((await transfer(f, "put_back", "conflict")).conflicts, ["a"]);
  assert.equal((await transfer(f, "remove_copy", "retain")).error, "unsaved_copy");
  assert.equal((await transfer(f, "put_back", "retry", { overwrite: ["a"] })).status, "done");
  assert.equal(read(f.projectDir, "a"), "A");
  await transfer(f, "undo_put_back", "last");
  assert.equal(read(f.projectDir, "a"), "manual");
});

test("new ignore rules cannot conceal edits of baseline files or mark newly ignored data as saved", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  write(f.projectDir, "notes.txt", "before");
  await f.trust();
  await create(f);
  const { workDir } = await completed(f);
  write(workDir, ".gitignore", "*.txt\n");
  write(workDir, "notes.txt", "after");
  write(workDir, "private.txt", "local");
  assert.equal((await transfer(f, "put_back", "put")).status, "done");
  assert.equal(read(f.projectDir, "notes.txt"), "after");
  assert.ok(!existsSync(join(f.projectDir, "private.txt")));
  const { workspace } = (await f.conversation()).task;
  assert.ok(workspace.kind === "copy" && workspace.putBackAt === undefined);
  assert.equal((await transfer(f, "remove_copy", "dirty")).error, "unsaved_copy");
  assert.equal((await transfer(f, "undo_put_back", "undo")).status, "done");
  assert.equal(read(f.projectDir, "notes.txt"), "before");
  assert.ok(!existsSync(join(f.projectDir, ".gitignore")));
});

test("an escaping link cannot be published, even as a sibling of another requested change", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  await f.trust();
  await create(f);
  const { workDir } = await completed(f);
  const other = join(f.root, "external");
  mkdirSync(other);
  write(other, "manual", "save");
  symlinkSync(other, join(workDir, "elsewhere"), process.platform === "win32" ? "junction" : "dir");
  write(workDir, "a", "A");
  const preview = await f.send({ type: "put_back_preview", taskId: "t" });
  assert.ok(
    preview.type === "put_back_preview" && preview.skipped.some((s) => s.path === "elsewhere"),
  );
  const result = await transfer(f, "put_back", "refused");
  assert.equal(result.status, "failed");
  assert.ok(!existsSync(join(f.projectDir, "a")));
  assert.equal((await transfer(f, "put_back", "partial", { paths: ["a"] })).status, "done");
  assert.equal(read(f.projectDir, "a"), "A");
  assert.equal((await transfer(f, "remove_copy", "retained")).error, "unsaved_copy");
  assert.equal((await transfer(f, "remove_copy", "delete", { force: true })).status, "done");
  assert.equal(read(other, "manual"), "save");
});

test("edit permission uses only the copy and keeps project instructions protected; text search stays on the source task", async (t) => {
  const f = await fixture(t, {
    turns: [
      [
        { op: "permission", toolId: "edit", kind: "edit", diffs: ["allowed"] },
        { op: "permission", toolId: "control", kind: "edit", diffs: ["AGENTS.md"] },
        { op: "permission", toolId: "outside", kind: "edit", diffs: ["../outside"] },
      ],
    ],
  });
  await f.trust();
  await f.send({
    type: "create",
    taskId: "t",
    commandId: "create",
    projectDir: f.projectDir,
    agentId: "test",
    text: "副本搜索",
    copy: {},
    permission: "edit",
  });
  await t.waitFor(async () => {
    const { entries } = await f.conversation();
    const approvals = entries.filter((e) => e.kind === "approval");
    assert.ok(approvals[0]?.approval.automatic && approvals[1]?.approval.status === "pending");
  }, SLOW);
  const pending = (await f.conversation()).entries.filter((e) => e.kind === "approval")[1];
  assert.ok(pending);
  await f.send({
    type: "approve",
    commandId: "yes",
    taskId: "t",
    requestId: pending.approval.requestId,
    optionId: "allow:1",
  });
  await t.waitFor(async () => {
    const { entries } = await f.conversation();
    const approvals = entries.filter((e) => e.kind === "approval");
    assert.equal(approvals[2]?.approval.status, "pending");
  }, SLOW);
  const search = await f.send({ type: "search", text: "副本搜索" });
  assert.ok(
    search.type === "search" &&
      search.hits.length > 0 &&
      search.hits.every((h) => h.taskId === "t"),
  );
  await f.send({ type: "stop", commandId: "stop", taskId: "t" });
});

test("a prepared worktree reconnects only to its registered directory, ignoring tracked cache entries", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] }, 3, undefined, {
    copies: AppSettings.parse({ copies: { prepareWhileTyping: true } }).copies,
  });
  repo(f.projectDir);
  git(f.projectDir, "config", "core.autocrlf", "true");
  write(f.projectDir, "a", "dirty\r\n");
  mkdirSync(join(f.projectDir, ".cache"));
  write(f.projectDir, ".cache/keep", "tracked");
  git(f.projectDir, "add", "-f", ".cache/keep");
  const stage = git(f.projectDir, "ls-files", "--stage");
  await f.trust();
  const prepared = await f.send({
    type: "prepare_copy",
    projectDir: f.projectDir,
    commandId: "pre",
  });
  assert.ok(prepared.type === "receipt" && prepared.status === "done", JSON.stringify(prepared));
  const [branch] = git(
    f.projectDir,
    "branch",
    "--list",
    "olivercode/*",
    "--format=%(refname:short)",
  ).split("\n");
  assert.ok(branch);
  await create(f);
  const task = await completed(f);
  assert.equal(task.workspace.kind, "copy");
  assert.equal(task.workspace.branch, branch);
  assert.equal(read(task.workDir, "a"), "dirty\r\n");
  const dir = task.workDir;
  write(dir, ".cache/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55");
  const list = await f.send({ type: "copies" });
  assert.ok(list.type === "copies" && list.copies[0]?.unsaved && !list.copies[0].cache);
  renameSync(dir, `${dir}-moved`);
  await f.reopen();
  const p = await f.send({ type: "restore_copy_preview", taskId: "t" });
  assert.ok(p.type === "restore_copy_preview" && p.action === "reconnect" && p.cause === "moved");
  const r = await f.send({
    type: "restore_copy",
    version: p.version,
    taskId: "t",
    commandId: "recover",
  });
  assert.ok(r.type === "receipt" && r.status === "done");
  assert.equal(git(dir, "branch", "--show-current"), branch);
  assert.equal(read(dir, ".cache/keep"), "tracked");
  assert.equal(git(f.projectDir, "ls-files", "--stage"), stage);
  assert.equal(git(f.projectDir, "branch", "--show-current"), "main");
});

test("restart keeps a unique file inserted into an interrupted worktree build", async (t) => {
  const tmp = temporary(t);
  const dir = join(tmp.root, "project");
  repo(dir);
  const exit = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./copies-crash.ts", import.meta.url)), tmp.root, gitPath],
    { encoding: "utf8" },
  );
  assert.equal(exit.status, 73, exit.stderr);
  const storage = join(tmp.root, "data", "copies");
  const [name] = readdirSync(storage);
  assert.ok(name);
  const work = join(storage, name, "w");
  write(work, "handwritten", "never discard");
  const f = await fixture(t, { turns: [] }, 3, tmp);
  await f.send({ type: "cleanup", commandId: "clean" });
  assert.equal(read(work, "handwritten"), "never discard");
  assert.ok(git(dir, "branch", "--list", "olivercode/*"));
  const copies = await f.send({ type: "copies" });
  assert.ok(copies.type === "copies" && copies.copies[0]?.status === "unknown");
});

test("local Git, prewarming, cleanup and recovery queue on the original repository lock", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }]] }, 3, undefined, {
    copies: AppSettings.parse({ copies: { prepareWhileTyping: true } }).copies,
  });
  repo(f.projectDir);
  await f.trust();
  const root = realpathSync.native(f.projectDir);
  const serial = t.mock.method(Copies.prototype, "serialized");
  const behindGit = async <T>(operation: () => Promise<T>, check: () => void) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const before = serial.mock.callCount();
    const gitBusy = f.engine.git.exclusive(root, async () => {
      entered.resolve();
      await release.promise;
    });
    await Promise.race([entered.promise, gitBusy]);
    const pending = operation();
    try {
      // Observe both queue entries so there is no timing gap between scheduling
      // the request and checking the actual worktree and refs.
      await t.waitFor(() => assert.equal(serial.mock.callCount(), before + 2), SLOW);
      const [gitCall, copyCall] = serial.mock.calls.slice(before);
      assert.ok(gitCall && copyCall);
      assert.equal(gitCall.this, copyCall.this);
      assert.equal(pathKey(copyCall.arguments[0]), pathKey(root));
      assert.equal(gitCall.arguments[0], copyCall.arguments[0]);
      check();
    } finally {
      release.resolve();
      await gitBusy;
    }
    return pending;
  };
  const branches = () => git(root, "branch", "--list", "olivercode/*");
  const pre = await behindGit(
    () => f.send({ type: "prepare_copy", projectDir: root, commandId: "pre" }),
    () => assert.equal(branches(), ""),
  );
  assert.ok(pre.type === "receipt" && pre.status === "done");
  assert.ok(branches());
  await create(f);
  const task = await completed(f);
  assert.equal(task.workspace.kind, "copy");
  assert.equal(task.workspace.method, "worktree");
  const removed = await behindGit(
    () => f.send({ type: "remove_copy", taskId: "t", commandId: "remove", cleanup: true }),
    () => assert.ok(existsSync(task.workDir) && branches()),
  );
  assert.ok(removed.type === "receipt" && removed.status === "done");
  assert.ok(!existsSync(task.workDir));
  assert.equal(branches(), "");
  const preview = await f.send({ type: "restore_copy_preview", taskId: "t" });
  assert.ok(preview.type === "restore_copy_preview" && preview.action === "snapshot");
  const restored = await behindGit(
    () =>
      f.send({ type: "restore_copy", taskId: "t", commandId: "restore", version: preview.version }),
    () => assert.deepEqual(readdirSync(dirname(dirname(task.workDir))), []),
  );
  assert.ok(restored.type === "receipt" && restored.status === "done");
  assert.equal(read((await f.conversation()).task.workDir, "a"), read(root, "a"));
});

test("网上起点按确认过的提交建独立命名副本，不带原目录未存内容", async (t) => {
  const f = await fixture(t, { turns: [[{ op: "echo" }], [{ op: "echo" }]] });
  const p = f.projectDir;
  repo(p);
  await f.trust();
  const baseCommit = git(p, "rev-parse", "HEAD");
  write(p, "a", "本机后来的版本");
  git(p, "commit", "-qam", "update");
  write(p, "a", "未存笔记");
  for (const taskId of ["first", "other"]) {
    await f.send({
      type: "create",
      taskId,
      commandId: taskId,
      projectDir: p,
      agentId: "test",
      text: "修复导航",
      copy: { base: "origin/topic", baseCommit, branchStem: "team/修复导航" },
    });
    const task = await completed(f, taskId);
    assert.equal(read(task.workDir, "a"), "committed\n");
    assert.match(git(task.workDir, "branch", "--show-current"), /^team\/修复导航-[a-f0-9]{8}$/);
  }
  assert.equal(read(p, "a"), "未存笔记");
  assert.equal(git(p, "branch", "--show-current"), "main");
});
