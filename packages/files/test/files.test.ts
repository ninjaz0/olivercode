import assert from "node:assert/strict";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { FilesApi } from "@olivercode/contracts";
import iconv from "iconv-lite";
import { createFiles } from "../src/index.ts";
import { windowsRoot } from "../src/paths.ts";

async function setup(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "oc-files-")));
  const projectDir = join(dir, "任务");
  await mkdir(projectDir);
  const scratchDir = join(dir, "临时");
  const trust = { check: async () => true };
  const service = createFiles({
    scratchDir,
    isTrusted: async (p) => p === projectDir && (await trust.check()),
  });
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  const api = service.handlers;
  const path = "测试.txt";
  const at = { projectDir, path };
  const file = join(projectDir, path);
  async function input(text: string, relative = path) {
    const current = await api.read({ ...at, path: relative });
    assert.equal(current.kind, "text");
    const { hash: baseHash, encoding, eol } = current;
    return { projectDir, path: relative, text, baseHash, encoding, eol };
  }
  return { dir, service, projectDir, scratchDir, trust, api, path, at, file, input };
}

test("Windows 驱动器、长路径和 UNC 只接受明确的文件系统位置", () => {
  assert.equal(windowsRoot("\\\\?\\C:\\folder\\MiXeD"), "C:\\folder\\MiXeD");
  assert.equal(windowsRoot("//?/UNC/server/share/测试"), "\\\\server\\share\\测试");
  for (const bad of [
    "C:rel",
    "C:/folder/COM1.txt",
    "C:/ntfs:stream",
    "//?/GLOBALROOT/Device/a",
    "//./pipe/x",
    "//?/C:/a/../b",
    "//?/C:/a./x",
  ]) {
    assert.throws(() => windowsRoot(bad), { code: "unsafe_path" });
  }
});

test("信任按真实根目录单独判断，拒绝外部链接、硬链接、设备名和相对路径歧义", async (t) => {
  const { dir, projectDir, api, at, file } = await setup(t);
  const outside = join(dir, "任务副本");
  await mkdir(outside);
  await writeFile(join(outside, at.path), "外部");
  await symlink(outside, join(projectDir, "出界"), "junction");
  await link(join(outside, at.path), file);
  await assert.rejects(api.read(at), { code: "unsafe_path" });
  await assert.rejects(api.read({ ...at, projectDir: outside }), { code: "not_trusted" });
  await assert.rejects(api.list({ ...at, path: "出界" }), { code: "unsafe_path" });
  for (const path of [
    "出界/测试.txt",
    "../任务副本/测试.txt",
    "/etc/file",
    "a/../b",
    "a//b",
    "A\\b",
    "D:文件",
    "./a",
    "Nul .txt",
    "ConIN$",
    "COM¹.sys",
    "lpt9",
    "x:stream",
    "x.",
    ".GiT/config",
    "\\\\?\\C:\\bad",
    "bad\0name",
  ]) {
    await assert.rejects(api.read({ ...at, path }), { code: "unsafe_path" });
  }
  assert.deepEqual((await api.find({ projectDir, query: "出界" })).paths, []);
});

test("临时目录在指定位置，名字不能当路径，也不会自动取得信任", async (t) => {
  const { api, scratchDir } = await setup(t);
  const dirs = await Promise.all(
    ["..", "../../out", "CON", "新建", "新建"].map((name) => api.makeScratch({ name })),
  );
  assert.equal(new Set(dirs.map((x) => x.projectDir)).size, dirs.length);
  for (const { projectDir } of dirs) {
    assert.equal(dirname(projectDir), scratchDir);
    assert.deepEqual(await readdir(projectDir), []);
    await assert.rejects(api.list({ projectDir, path: "" }), { code: "not_trusted" });
  }
});

test("UTF-8、带 BOM 的 UTF-8、UTF-16 两个方向和 GB18030 的字节、混合换行与增补字符", async (t) => {
  const { file, api, at, input } = await setup(t);
  for (const encoding of ["utf8", "utf8bom", "utf16le", "utf16be", "gb18030"] as const) {
    const bytes = (s: string) =>
      iconv.encode(s, encoding === "utf8bom" ? "utf8" : encoding, {
        addBOM: encoding === "utf8bom" || encoding.startsWith("utf16"),
      });
    const source = "你好𠀀€\r\n再见\n结尾";
    await writeFile(file, bytes(source));
    const current = await api.read(at);
    assert.equal(current.kind, "text");
    assert.equal(current.encoding, encoding);
    assert.equal(current.text, source);
    assert.equal(current.eol, "crlf");
    assert.equal((await api.write(await input(source.replaceAll("\r", "")))).status, "saved");
    assert.deepEqual(await readFile(file), bytes(source));
    const saved = await api.write(await input("改了😃\n再见\n结尾\n"));
    assert.equal(saved.status, "saved");
    assert.deepEqual(await readFile(file), bytes("改了😃\r\n再见\n结尾\r\n"));
    await assert.rejects(api.write(await input("坏字\ud800")), { code: "unencodable" });
  }
  const raw = Buffer.from("d6d095328236cec40d0a", "hex");
  await writeFile(file, raw);
  const edited = await input("中𠀀文\n中");
  assert.equal(edited.encoding, "gb18030");
  await api.write(edited);
  assert.deepEqual(await readFile(file), Buffer.concat([raw, Buffer.from("d6d0", "hex")]));
});

test("连续自动保存短暂只剩 ASCII 或没有换行，仍沿用原 GB18030 和 CRLF", async (t) => {
  const { file, api, input } = await setup(t);
  await writeFile(file, iconv.encode("中文\r\n", "gb18030"));
  const edit = await input("abc");
  const first = await api.write(edit);
  assert.equal(first.status, "saved");
  const next = await api.write({ ...edit, baseHash: first.hash, text: "a𠀀\nb" });
  assert.equal(next.status, "saved");
  assert.deepEqual(await readFile(file), iconv.encode("a𠀀\r\nb", "gb18030"));
  await assert.rejects(api.write({ ...edit, baseHash: next.hash, encoding: "utf8" }), {
    code: "encoding_changed",
  });
});

test("无 BOM 的 UTF-16 保持字节序，坏字节不当可编辑文本", async (t) => {
  const { file, at, input, api } = await setup(t);
  for (const enc of ["utf16le", "utf16be"] as const) {
    await writeFile(file, iconv.encode("one二\n", enc));
    const edit = await input("two三\n");
    assert.equal(edit.encoding, enc);
    await api.write(edit);
    assert.deepEqual(await readFile(file), iconv.encode("two三\n", enc));
  }
  for (const raw of ["efbbbfff", "fffe01", "feffd800", "81"]) {
    await writeFile(file, Buffer.from(raw, "hex"));
    assert.equal((await api.read(at)).kind, "binary");
  }
});

test("冲突返回另一版，重新选择后再次变化仍保留两版，删除后不重建", async (t) => {
  const { file, api, input, projectDir } = await setup(t);
  await writeFile(file, "旧");
  const mine = await input("我改的");
  await writeFile(file, "磁盘");
  const result = await api.write(mine);
  assert.equal(result.status, "conflict");
  assert.equal(result.current.kind, "text");
  assert.equal(result.current.text, "磁盘");
  const retry = { ...mine, baseHash: result.current.hash };
  await writeFile(file, "第三版");
  assert.equal((await api.write(retry)).status, "conflict");
  assert.equal(await readFile(file, "utf8"), "第三版");
  await unlink(file);
  assert.deepEqual(await api.write(retry), { status: "conflict", current: { kind: "missing" } });
  assert.deepEqual(await readdir(projectDir), []);
});

test("并发保存只有一个成功，写完临时文件再改动、撤信都不覆盖", async (t) => {
  const { trust, file, api, input, path, projectDir } = await setup(t);
  await writeFile(file, "初始");
  const first = await input("甲");
  const both = await Promise.all([api.write(first), api.write({ ...first, text: "乙" })]);
  assert.deepEqual(both.map((x) => x.status).sort(), ["conflict", "saved"]);
  const request = await input("新");
  let count = 0;
  trust.check = async () => {
    if (++count === 2) await writeFile(file, "写到一半改的");
    return true;
  };
  const conflict = await api.write(request);
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.current.kind, "text");
  assert.equal(conflict.current.text, "写到一半改的");
  const next = await input("新");
  count = 0;
  trust.check = async () => ++count === 1;
  await assert.rejects(api.write(next), { code: "not_trusted" });
  assert.deepEqual(await readdir(projectDir), [path]);
  assert.equal(await readFile(file, "utf8"), "写到一半改的");
});

test("保存时父目录被换成出界链接，外面的文件不变", async (t) => {
  const { trust, dir, projectDir, api, input, path } = await setup(t);
  const sub = join(projectDir, "sub"),
    outside = join(dir, "other");
  await mkdir(sub);
  await mkdir(outside);
  for (const p of [sub, outside]) await writeFile(join(p, path), "相同");
  const change = await input("更新", `sub/${path}`);
  let calls = 0;
  trust.check = async () => {
    if (++calls === (process.platform === "win32" ? 1 : 2)) {
      await rename(sub, join(projectDir, "renamed"));
      await symlink(outside, sub, "junction");
    }
    return true;
  };
  await assert.rejects(api.write(change), { code: "unsafe_path" });
  assert.equal(await readFile(join(outside, path), "utf8"), "相同");
  assert.deepEqual(await readdir(outside), [path]);
  assert.deepEqual(await readdir(join(projectDir, "renamed")), [path]);
});

test("目录、查找、忽略规则、图片和过大文件只读", async (t) => {
  const { file, api, at, input, projectDir } = await setup(t);
  await writeFile(join(projectDir, ".gitignore"), "*.log\n!例外.log\n");
  await mkdir(join(projectDir, "dist"));
  await mkdir(join(projectDir, "文档"));
  for (const s of ["1.log", "文档/例外.log", "dist/例外.log"])
    await writeFile(join(projectDir, s), "x");
  const result = await api.list({ projectDir, path: "" });
  assert.equal(result.items.find((x) => x.name === "dist")?.ignored, true);
  assert.equal(result.items.find((x) => x.name === "1.log")?.ignored, true);
  assert.deepEqual((await api.find({ projectDir, query: ".LOG" })).paths, ["文档/例外.log"]);
  await writeFile(file, Buffer.from("89504e470d0a1a0a", "hex"));
  const image = await api.read(at);
  assert.equal(image.kind, "binary");
  assert.equal(image.mimeType, "image/png");
  assert.ok(image.data);
  await writeFile(file, Buffer.alloc(16 * 1024 * 1024 + 1, 65));
  const big = await api.read(at);
  assert.equal(big.kind, "text");
  assert.equal(big.truncated, true);
  await assert.rejects(api.write(await input("短")), { code: "not_editable" });
});

test("监视合并通知，重复订阅分别释放，撤信提示手动刷新", async (t) => {
  const { api, at, service, trust, file } = await setup(t);
  const events: Array<ReturnType<typeof FilesApi.events.parse>> = [];
  service.subscribe((e) => events.push(FilesApi.events.parse(e)));
  const arg = { projectDir: at.projectDir };
  await api.watch(arg);
  await api.watch(arg);
  await api.unwatch(arg);
  const waitFor = async (test: () => boolean) => {
    for (let i = 0; i < 80 && !test(); i++) await delay(25);
    assert.ok(test(), JSON.stringify(events));
  };
  await Promise.all(Array.from({ length: 12 }, (_, i) => writeFile(`${file}${i}`, "1")));
  await waitFor(() => events.some((e) => e.paths.includes(`${at.path}0`)));
  assert.ok(events.length < 12);
  trust.check = async () => false;
  await writeFile(file, "changed");
  await waitFor(() => events.some((e) => !!e.watchFailed));
  await api.unwatch(arg);
  await service.close();
  await assert.rejects(api.read(at), { code: "closed" });
});

test("方案只在工作目录内新建，保留 Markdown 和换行，冲突时不替换", async (t) => {
  const { projectDir, api, trust } = await setup(t);
  const data = {
    projectDir,
    path: "方案.md",
    text: "# 标题\r\n\r\n- **第一步**\r\n",
    baseHash: null,
    encoding: "utf8",
    eol: "crlf",
  } as const;
  const saved = await api.write(data);
  assert.equal(saved.status, "saved");
  assert.equal((await api.write({ ...data, text: "不同的方案" })).status, "conflict");
  assert.equal(await readFile(join(projectDir, data.path), "utf8"), data.text);
  await assert.rejects(api.write({ ...data, path: "../外部.md" }));
  await assert.rejects(api.write({ ...data, path: "运行.cmd" }));
  trust.check = async () => false;
  await assert.rejects(api.write({ ...data, path: "新方案.md" }));
});

test("分段读绑定根目录、文件和版本，替换、撤信和关闭会作废", async (t) => {
  const { at, file, trust, api } = await setup(t);
  const bytes = Buffer.alloc(1048599, 6);
  await writeFile(file, bytes);
  const { size, ...key } = await api.openPreview(at);
  assert.equal(size, bytes.length);
  const range = { ...key, offset: 1048576, length: 100 };
  assert.deepEqual(await api.readRange(range), {
    data: bytes.subarray(range.offset).toString("base64"),
    eof: true,
  });
  for (const field of ["version", "path", "projectDir", "handle"]) {
    await assert.rejects(api.readRange({ ...range, [field]: "other" }), {
      code: "preview_expired",
    });
  }
  for (const length of [0, -1, 0.5, 1048577]) {
    assert(!FilesApi.methods.readRange.input.safeParse({ ...range, length }).success);
    await assert.rejects(api.readRange({ ...range, length }));
  }
  await rename(file, `${file}.old`);
  await writeFile(file, bytes);
  await assert.rejects(api.readRange(range), { code: "file_changed" });
  await assert.rejects(api.readRange(range), { code: "preview_expired" });
  const second = await api.openPreview(at);
  trust.check = async () => false;
  await assert.rejects(api.readRange({ ...range, ...second }), { code: "not_trusted" });
  trust.check = async () => true;
  const third = await api.openPreview(at);
  await api.closePreview(third);
  await assert.rejects(api.readRange({ ...range, ...third }));
  const fourth = await api.openPreview(at);
  await writeFile(file, Buffer.alloc(bytes.length, 1));
  // Two writes within one tick of the file system clock share a timestamp.
  await utimes(file, new Date(), new Date(Date.now() + 5000));
  await assert.rejects(api.readRange({ ...range, ...fourth }), { code: "file_changed" });
  await assert.rejects(api.openPreview({ ...at, path: "../x" }));
});

test("两份都留仅接受完整读取的版本，拒绝截断和虚构的版本", async (t) => {
  const { file, api, at } = await setup(t);
  await writeFile(file, Buffer.alloc(16777217, 65));
  const draft = {
    ...at,
    baseHash: "0".repeat(64),
    encoding: "utf8" as const,
    eol: "lf" as const,
    text: "新稿",
  };
  const base = await api.read(at);
  assert.equal(base.kind, "text");
  assert.equal(base.truncated, true);
  assert.equal(
    FilesApi.methods.saveCopy.input.safeParse({ ...draft, baseHash: base.hash }).success,
    false,
  );
  await assert.rejects(api.saveCopy(draft), { code: "not_editable" });
  await assert.rejects(api.saveCopy({ ...draft, baseHash: base.hash }), { code: "not_editable" });
});

test("两份都留在原件修改或删除后仍保存草稿，重复或并发操作不覆盖已有文件", async (t) => {
  const { file, projectDir, api, input } = await setup(t);
  await writeFile(file, iconv.encode("结算\r\n清单", "gb18030"));
  const draft = await input("草稿\n新");
  await writeFile(file, "其他人");
  assert.equal((await api.write(draft)).status, "conflict");
  const names = await Promise.all([api.saveCopy(draft), api.saveCopy(draft)]);
  assert.deepEqual(names.map((n) => n.path).sort(), ["测试（副本 2）.txt", "测试（副本）.txt"]);
  for (const n of names)
    assert.deepEqual(
      await readFile(join(projectDir, n.path)),
      iconv.encode("草稿\r\n新", "gb18030"),
    );
  assert.equal(await readFile(file, "utf8"), "其他人");
  await unlink(file);
  assert.equal((await api.saveCopy(draft)).path, "测试（副本 3）.txt");
  assert.equal((await readdir(projectDir)).length, 3);
});
test("自动保存后保留副本不丢 BOM，拒绝同名的替换目录", async (t) => {
  const { projectDir, api, input } = await setup(t);
  const dir = join(projectDir, "资料");
  await mkdir(dir);
  await writeFile(join(dir, "内容.txt"), "\ufeff原稿");
  const draft = await input("修订", "资料/内容.txt");
  const result = await api.write(draft);
  assert.equal(result.status, "saved");
  const next = { ...draft, baseHash: result.hash, text: "" };
  const copy = await api.saveCopy(next);
  assert.equal(await readFile(join(projectDir, copy.path), "utf8"), "\ufeff");
  await rename(dir, `${dir}2`);
  await mkdir(dir);
  await assert.rejects(api.saveCopy(next), { code: "unsafe_path" });
});
