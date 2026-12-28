import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Snapshots } from "../src/index.ts";
import {
  fileMode,
  localNtfsDevice,
  native,
  platformSettings,
  retry,
  validPath,
} from "../src/platform.ts";
import { reusable } from "../src/scan.ts";

const win = process.platform === "win32";
const gitPath =
  execFileSync(win ? "where.exe" : "which", ["git"], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)[0] ?? "";
async function fixture(t: TestContext, maxBytes?: number) {
  const tmp = mkdtempSync(join(tmpdir(), "snapshot-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const root = join(tmp, "新 项目");
  mkdirSync(root);
  const dataDir = join(tmp, "data");
  const opts = { root, dataDir, gitPath, maxBytes };
  const snapshots = await Snapshots.open(opts);
  const path = (...parts: string[]) => join(root, ...parts);
  const write = (name: string, data: string | Buffer) => writeFileSync(native(path(name)), data);
  return { tmp, root, path, write, opts, snapshots };
}

test("Git isolation, raw bytes, modes, exact renames, binary and empty files, diff and undo of undo", async (t) => {
  const { tmp, root, path, write, snapshots } = await fixture(t);
  mkdirSync(path(".git"));
  write(".git/config", "[broken");
  write(".git/index", "user index");
  write(".git/HEAD", "user head");
  write(".gitattributes", "* text eol=lf filter=evil\n");
  const config = join(tmp, "config");
  writeFileSync(
    config,
    '[filter "evil"]\n clean = false\n required = true\n[commit]\n gpgSign = true\n[core]\n autocrlf = true\n',
  );
  const env = {
    GIT_DIR: path(".git"),
    GIT_WORK_TREE: root,
    GIT_CONFIG_GLOBAL: config,
    GIT_INDEX_FILE: path(".git/index"),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: path(".git"),
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  write("中文 文件", "一\r\n二\r\n");
  write("旧名", "同一个文件");
  write("empty", "");
  write("bin", Buffer.from([0xff, 0, 1]));
  write("run", "x");
  if (!win) chmodSync(path("run"), 0o755);
  const before = await snapshots.take();
  write("中文 文件", "三\r\n");
  renameSync(path("旧名"), path("新名"));
  rmSync(path("empty"));
  write("added", "新增内容");
  write("bin", Buffer.from([0, 2]));
  if (!win) chmodSync(path("run"), 0o644);
  const after = await snapshots.take();
  const changes = await snapshots.changes(before.id, after.id);
  assert.equal(changes.changes.find((c) => c.path === "新名")?.oldPath, "旧名");
  assert.equal(changes.changes.find((c) => c.path === "added")?.kind, "added");
  assert.equal(changes.changes.find((c) => c.path === "empty")?.kind, "deleted");
  assert.equal((await snapshots.diff(before.id, after.id, "中文 文件")).before, "一\r\n二\r\n");
  assert.equal(
    (await snapshots.diff(before.id, after.id, "bin")).before,
    Buffer.from([255, 0, 1]).toString("base64"),
  );
  write("other", "later");
  const result = await snapshots.restore(before.id, after.id);
  assert.ok(result.status === "done");
  assert.deepEqual(readFileSync(path("bin")), Buffer.from([255, 0, 1]));
  assert.equal(readFileSync(path("中文 文件"), "utf8"), "一\r\n二\r\n");
  assert.ok(existsSync(path("旧名")) && !existsSync(path("added")));
  if (!win) assert.ok(lstatSync(path("run")).mode & 0o100);
  assert.equal(readFileSync(path("other"), "utf8"), "later");
  await snapshots.restore(result.journal.backup, before.id, { paths: result.journal.paths });
  assert.ok(existsSync(path("新名")) && existsSync(path("added")));
  assert.deepEqual(readdirSync(path(".git")).sort(), ["HEAD", "config", "index"]);
  assert.equal(readFileSync(path(".git/index"), "utf8"), "user index");
});
test("nested ignores, large files and default skips cannot become deletions", async (t) => {
  const { write, path, snapshots } = await fixture(t, 64);
  mkdirSync(path("nested"));
  mkdirSync(path("node_modules"));
  write(".gitignore", "*.tmp\nprivate/\n");
  write("nested/.gitignore", "!keep.tmp\n");
  write("nested/keep.tmp", "ok");
  write("nested/ignored.tmp", "ignored");
  write("large", "small");
  const before = await snapshots.take();
  write("large", "x".repeat(65));
  write("node_modules/data", "new");
  write("nested/keep.tmp", "later");
  const after = await snapshots.take();
  assert.deepEqual(
    (await snapshots.changes(before.id, after.id)).changes.map((c) => c.path),
    ["nested/keep.tmp"],
  );
  assert.ok(after.skipped.some((s) => s.path === "large" && s.reason === "too_large"));
  assert.ok(after.skipped.some((s) => s.path === "node_modules"));
  await snapshots.restore(before.id, after.id);
  assert.equal(readFileSync(path("large")).length, 65);
  assert.equal(readFileSync(path("nested/keep.tmp"), "utf8"), "ok");
  assert.equal(existsSync(path(".git")), false);
});
test("overwriting a conflict requires an explicit path and its backup can be restored", async (t) => {
  const { write, path, snapshots } = await fixture(t);
  write("a", "a");
  write("b", "b");
  const before = await snapshots.take();
  write("a", "A");
  write("b", "B");
  const after = await snapshots.take();
  write("a", "manual");
  write("c", "later");
  assert.deepEqual(await snapshots.restore(before.id, after.id), {
    status: "conflict",
    conflicts: ["a"],
  });
  assert.equal(readFileSync(path("b"), "utf8"), "B");
  const undo = await snapshots.restore(before.id, after.id, { overwrite: ["a"] });
  assert.ok(undo.status === "done");
  write("c", "newer");
  await snapshots.restore(undo.journal.backup, before.id, { paths: undo.journal.paths });
  assert.equal(readFileSync(path("a"), "utf8"), "manual");
  assert.equal(readFileSync(path("c"), "utf8"), "newer");
});
test("directory links are never traversed, also when a parent is replaced after the turn", async (t) => {
  const { tmp, path, write, snapshots } = await fixture(t);
  const outside = join(tmp, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "a"), "outside");
  mkdirSync(path("folder"));
  write("folder/a", "initial");
  symlinkSync(outside, path("link"), win ? "junction" : "dir");
  const before = await snapshots.take();
  assert.equal(
    before.files.some((f) => f.path.startsWith("link/")),
    false,
  );
  write("folder/a", "now");
  rmSync(path("link"));
  const after = await snapshots.take();
  rmSync(path("folder"), { recursive: true });
  symlinkSync(outside, path("folder"), win ? "junction" : "dir");
  assert.equal((await snapshots.restore(before.id, after.id)).status, "conflict");
  assert.equal(readFileSync(join(outside, "a"), "utf8"), "outside");
  if (!win) {
    rmSync(path("folder"));
    mkdirSync(path("folder"));
    write("folder/a", "now");
    assert.equal((await snapshots.restore(before.id, after.id)).status, "done");
    assert.equal(readlinkSync(path("link")), outside);
  }
});
test("deep paths and file-directory replacement", async (t) => {
  const { path, write, snapshots } = await fixture(t);
  const long = Array(9).fill("abcdefghijklmnopqrstuvwxyz0123456789").join("/");
  mkdirSync(native(path(long)), { recursive: true });
  write(`${long}/test`, "deep");
  write("change", "file");
  const before = await snapshots.take();
  rmSync(path("change"));
  mkdirSync(path("change"));
  write("change/x", "inside");
  write(`${long}/test`, "changed");
  const after = await snapshots.take();
  await snapshots.restore(before.id, after.id);
  assert.equal(readFileSync(native(path(`${long}/test`)), "utf8"), "deep");
  assert.equal(readFileSync(path("change"), "utf8"), "file");
});
for (const direction of ["finish", "rollback"] as const)
  test(`abrupt process exit halfway through restore: ${direction}`, async (t) => {
    const { path, write, opts, snapshots } = await fixture(t);
    for (const name of ["a", "b", "c"]) write(name, "old");
    const left = await snapshots.take();
    for (const name of ["a", "b", "c"]) write(name, "new");
    const right = await snapshots.take();
    const crash = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./power-loss.ts", import.meta.url)),
        opts.root,
        opts.dataDir,
        gitPath,
        left.id,
        right.id,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(crash.status, 72, crash.stderr);
    const reopened = await Snapshots.open(opts);
    assert.ok(await reopened.pending());
    await assert.rejects(reopened.take(), /recovery_pending/);
    await reopened.recover(direction);
    assert.equal(await reopened.pending(), undefined);
    for (const name of ["a", "b", "c"])
      assert.equal(readFileSync(path(name), "utf8"), direction === "finish" ? "old" : "new");
  });
test("seeded randomized changes round trip byte for byte", async (t) => {
  const { path, write, snapshots } = await fixture(t);
  let seed = 0xceed;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const files = Array.from({ length: 9 }, (_, i) => `文 ${i}`);
  const read = () => files.map((f) => (existsSync(path(f)) ? readFileSync(path(f)) : undefined));
  function mutate() {
    const name = files[rand() % files.length] ?? "";
    if (rand() % 4 === 0) rmSync(path(name), { force: true });
    else write(name, Buffer.from(Array.from({ length: rand() % 90 }, () => rand() % 256)));
  }
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 12; i++) mutate();
    const expected = read();
    const a = await snapshots.take();
    for (let i = 0; i < 40; i++) mutate();
    const b = await snapshots.take();
    assert.equal((await snapshots.restore(a.id, b.id)).status, "done");
    assert.deepEqual(read(), expected);
  }
});
test("Windows namespacing, invalid paths, file locks and mode handling", async () => {
  assert.ok(native("C:\\工作\\file", "win32").startsWith("\\\\?\\"));
  assert.equal(fileMode(0o755, "win32"), "100644");
  assert.deepEqual(platformSettings("win32"), {
    windows: true,
    posixMode: false,
    nullFile: "NUL",
    ignoreCase: true,
  });
  for (const invalid of ["a/AUX.txt", "a/trailing.", "x:stream", "a/LPT1", "forbidden?"])
    assert.equal(validPath(invalid, "win32"), false);
  for (const path of ["../file", "C:\\invalid", "a/.Git/config", "a/GIT~1/config", "./x"])
    assert.equal(validPath(path), false);
  let tries = 0;
  const value = await retry(async () => {
    if (++tries < 3) throw Object.assign(new Error(), { code: "EBUSY" });
    return true;
  });
  assert.ok(value);
  assert.equal(tries, 3);
  await assert.rejects(
    retry(async () => {
      throw Object.assign(new Error("locked"), { code: "EPERM" });
    }),
    /locked/,
  );
});

test("an inaccessible file is listed and never restored as an accidental deletion", async (t) => {
  const { path, write, snapshots } = await fixture(t);
  write("locked", "original");
  const left = await snapshots.take();
  write("locked", "external");
  const file = path("locked");
  let release: () => Promise<void>;
  if (win) {
    const { spawn } = await import("node:child_process");
    const lock = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        '$f = [IO.File]::Open($env:TEST_LOCK, "Open", "ReadWrite", "None"); [Console]::WriteLine("ready"); [Console]::ReadLine(); $f.Dispose()',
      ],
      { env: { ...process.env, TEST_LOCK: file }, windowsHide: true },
    );
    const done = new Promise<void>((resolve, reject) => {
      lock.once("close", () => resolve());
      lock.once("error", reject);
    });
    release = async () => {
      lock.stdin.end("\n");
      await done;
    };
    let ready = "";
    lock.stdout.on("data", (chunk) => {
      ready += chunk;
    });
    try {
      await t.waitFor(() => assert.ok(ready.includes("ready")), { timeout: 10000 });
    } catch (e) {
      await release();
      throw e;
    }
  } else {
    chmodSync(file, 0);
    release = async () => chmodSync(file, 0o600);
  }
  try {
    const right = await snapshots.take();
    assert.ok(right.skipped.some((s) => s.path === "locked" && s.reason === "unreadable"));
    const delta = await snapshots.changes(left.id, right.id);
    assert.deepEqual(delta.changes, []);
  } finally {
    await release();
  }
  assert.equal(readFileSync(file, "utf8"), "external");
});

test("an invalid data directory leaves the work tree untouched, including through aliases", async (t) => {
  const { root, tmp, path, opts } = await fixture(t);
  const alias = join(tmp, "alias");
  symlinkSync(root, alias, win ? "junction" : "dir");
  await assert.rejects(
    Snapshots.open({ ...opts, dataDir: join(alias, "created") }),
    /overlapping_data/,
  );
  await assert.rejects(Snapshots.open({ ...opts, dataDir: path(".git", "data") }), /invalid_root/);
  assert.deepEqual(readdirSync(root), []);
});

test("progress, cancellation during import and byte-exact loose objects", async (t) => {
  const { snapshots, write, path } = await fixture(t);
  const bytes = Buffer.alloc(2 * 1024 * 1024, 13);
  write("a", bytes);
  write("b", "next");
  const controller = new AbortController();
  await assert.rejects(
    snapshots.take({
      signal: controller.signal,
      onProgress: (p) => {
        if (p.files) controller.abort();
      },
    }),
    { name: "AbortError" },
  );
  assert.ok(!existsSync(join(snapshots.directory, "latest")));
  const progress: number[] = [];
  const before = await snapshots.take({
    onProgress: (p) => {
      progress.push(p.files);
      if (p.done) assert.equal(p.bytes, bytes.length + 4);
    },
  });
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 2);
  write("a", "small");
  const after = await snapshots.take();
  await snapshots.restore(before.id, after.id);
  assert.deepEqual(readFileSync(path("a")), bytes);
});
test("reopen cache rejects recent files and same-size edits with restored mtime", async (t) => {
  const { snapshots, write, path, opts } = await fixture(t);
  write("a", "1234");
  const when = new Date(Date.now() - 10000);
  utimesSync(path("a"), when, when);
  const info = lstatSync(path("a"), { bigint: true });
  const a = await snapshots.take();
  const first = a.files[0];
  assert.ok(first);
  assert.equal(reusable(info, first, Date.now(), "darwin"), false);
  const oldSample = { ...first, sampled: Date.now() + 3000 };
  const later = Date.now() + 5000;
  assert.equal(reusable(info, oldSample, later, "win32", info.dev), true);
  assert.equal(reusable(info, oldSample, later, "win32"), false);
  assert.equal(reusable(info, oldSample, later, "win32", info.dev + 1n), false);
  for (const missing of [{ ino: 0n }, { ctimeNs: 0n }, { ctimeNs: -11644473600000000000n }]) {
    // Even an exact fingerprint match cannot make missing metadata trustworthy.
    const fake = Object.assign(Object.create(Object.getPrototypeOf(info)), info, missing);
    const stamp = [
      fake.dev,
      fake.ino,
      fake.size,
      fake.mtimeNs,
      fake.ctimeNs,
      fake.mode,
      fake.nlink,
    ].join(":");
    assert.equal(reusable(fake, { ...oldSample, stamp }, later, "win32", info.dev), false);
  }
  await delay(1200);
  const other = await Snapshots.open(opts);
  let hits = -1;
  const b = await other.take({
    onProgress: (p) => {
      hits = p.cached;
    },
  });
  assert.equal(b.id, a.id);
  if (
    !win &&
    info.ctimeNs % 1000000n !== 0n &&
    BigInt(first.sampled ?? 0) * 1000000n > info.ctimeNs + 1000n
  )
    assert.equal(hits, 1);
  write("a", "4321");
  utimesSync(path("a"), when, when);
  const c = await other.take({
    onProgress: (p) => {
      hits = p.cached;
    },
  });
  assert.equal(hits, 0);
  assert.equal((await other.diff(b.id, c.id, "a")).after, "4321");
});
test("numstat, read-only preview, grouped rename and selection revalidation", async (t) => {
  const { snapshots, write, path } = await fixture(t);
  write("一 二", "first\r\nold\r\n");
  write("old", "move");
  write("delete", "one\ntwo");
  write("bin", Buffer.from([0, 1]));
  const before = await snapshots.take();
  write("一 二", "first\r\nnew\r\nextra\r\n");
  renameSync(path("old"), path("renamed"));
  rmSync(path("delete"));
  write("bin", Buffer.from([0, 2]));
  write("new", "one\n");
  const after = await snapshots.take();
  const changes = await snapshots.changes(before.id, after.id);
  assert.deepEqual(
    changes.changes.map((c) => [c.path, c.additions, c.deletions]),
    [
      ["bin", undefined, undefined],
      ["delete", 0, 2],
      ["new", 1, 0],
      ["renamed", 0, 0],
      ["一 二", 2, 1],
    ],
  );
  assert.equal((await snapshots.diff(before.id, after.id, "一 二")).change.additions, 2);
  write("new", "manual");
  const files = readdirSync(snapshots.directory);
  const preview = await snapshots.preview(before.id, after.id);
  assert.deepEqual(readdirSync(snapshots.directory), files);
  assert.deepEqual(
    preview.filter((p) => p.modified).map((p) => p.path),
    ["new"],
  );
  assert.equal(preview.find((p) => p.path === "renamed")?.oldPath, "old");
  assert.equal(
    (await snapshots.restore(before.id, after.id, { selection: ["renamed"] })).status,
    "done",
  );
  assert.ok(existsSync(path("old")) && !existsSync(path("renamed")));
  assert.equal(readFileSync(path("new"), "utf8"), "manual");
  assert.equal(
    (await snapshots.preview(before.id, after.id, ["renamed"])).find((p) => p.path === "renamed")
      ?.canUndo,
    false,
  );
  write("delete", "late");
  assert.equal(
    (await snapshots.restore(before.id, after.id, { selection: ["delete"] })).status,
    "conflict",
  );
  await assert.rejects(
    snapshots.restore(before.id, after.id, { selection: ["bogus"] }),
    /unknown_change/,
  );
});
test("retention protects recent, referenced and recovery snapshots", async (t) => {
  const { snapshots, write, opts, path } = await fixture(t);
  const orphan = await snapshots.take();
  write("a", "one");
  const target = await snapshots.take();
  write("a", "two");
  const expected = await snapshots.take();
  write("a", "manual");
  const interrupted = await Snapshots.open({
    ...opts,
    afterFile: () => {
      throw new Error("interrupt");
    },
  });
  await assert.rejects(
    interrupted.restore(target.id, expected.id, { overwrite: ["a"] }),
    /interrupt/,
  );
  const store = await Snapshots.open(opts);
  assert.deepEqual(await store.cleanup(new Set(), 0), []);
  assert.deepEqual(await store.cleanup(new Set([expected.id]), Infinity), [orphan.id]);
  await store.recover("rollback");
  assert.equal(readFileSync(path("a"), "utf8"), "manual");
  await assert.rejects(store.get(orphan.id), { code: "ENOENT" });
  await store.cleanup(new Set([expected.id]), Infinity);
  assert.equal((await store.take()).files.length, 1);
});

test("only verified local NTFS drives permit Windows cache hits", async () => {
  let calls = 0;
  const fixed = async (drive: string) => {
    calls++;
    assert.equal(drive, "C:\\");
    return { dev: 71n, type: "Fixed", format: "NTFS" };
  };
  assert.equal(await localNtfsDevice("C:/project", "win32", fixed), 71n);
  assert.equal(await localNtfsDevice("\\\\?\\C:\\long", "win32", fixed), 71n);
  for (const path of ["\\\\server\\share\\p", "\\\\?\\UNC\\server\\share\\p", "\\\\.\\disk"]) {
    assert.equal(await localNtfsDevice(path, "win32", fixed), undefined);
  }
  assert.equal(calls, 2);
  for (const volume of [
    { dev: 1n, type: "Network", format: "NTFS" },
    { dev: 1n, type: "Removable", format: "exFAT" },
    { dev: 1n, type: "Fixed", format: "FAT32" },
    { dev: 1n, type: "Unknown", format: "NTFS" },
    { dev: 0n, type: "Fixed", format: "NTFS" },
  ])
    assert.equal(await localNtfsDevice("Z:\\project", "win32", async () => volume), undefined);
  assert.equal(
    await localNtfsDevice("Z:\\project", "win32", async () => {
      throw new Error("no probe");
    }),
    undefined,
  );
});

// GitHub's Windows job must run this test even if its Node binary is misconfigured.
// Never skip on an unrecognized drive: a failed probe or a cache miss must fail CI.
if (win || process.env.RUNNER_OS === "Windows") {
  test("Windows NTFS cache detects same-size changes after resetting mtime", async (t) => {
    assert.equal(process.platform, "win32");
    const { snapshots, write, path } = await fixture(t);
    const file = path("cache.txt");
    const mtime = new Date(Date.UTC(2020, 0, 1));
    const stat = () => lstatSync(file, { bigint: true });
    write("cache.txt", "before");
    utimesSync(file, mtime, mtime);
    const initial = stat();
    assert.ok(initial.ctimeNs > 0n && initial.ino !== 0n);
    // Both samples must be outside the freshness window. This exercises the
    // ChangeTime comparison, not just the recent-write fallback.
    await delay(2100);
    const before = await snapshots.take();
    let hits = -1;
    const onProgress = (p: { cached: number }) => {
      hits = p.cached;
    };
    assert.equal((await snapshots.take({ onProgress })).id, before.id);
    assert.equal(hits, 1, "expected a real NTFS cache hit");
    write("cache.txt", "edited");
    utimesSync(file, mtime, mtime);
    const edited = stat();
    assert.equal(edited.size, initial.size);
    assert.equal(edited.ino, initial.ino);
    assert.equal(edited.mtimeNs, initial.mtimeNs);
    assert.notEqual(edited.ctimeNs, initial.ctimeNs);
    await delay(2100);
    const after = await snapshots.take({ onProgress });
    assert.equal(hits, 0);
    const diff = await snapshots.diff(before.id, after.id, "cache.txt");
    assert.equal(diff.before, "before");
    assert.equal(diff.after, "edited");
  });
}

test("同路径同增删行数的文件再次变化时，复核标记必须失效", async (t) => {
  const { write, snapshots } = await fixture(t);
  write("a", "zero\n");
  const before = await snapshots.take();
  write("a", "蓝色\n");
  const blue = await snapshots.take();
  write("a", "绿色\n");
  const green = await snapshots.take();
  const fingerprint = async (id: string) =>
    (await snapshots.changes(before.id, id)).changes[0]?.fingerprint;
  const seen = await fingerprint(blue.id);
  assert.ok(seen);
  assert.equal(await fingerprint(blue.id), seen);
  assert.notEqual(await fingerprint(green.id), seen);
});
