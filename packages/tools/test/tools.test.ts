import assert from "node:assert/strict";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fillPrompts, Tool, ToolManifest, ToolsApi, toolFolderName } from "@olivercode/contracts";
import { unzipSync, zipSync } from "fflate";
import { createTools, resolveSeed } from "../src/index.ts";
import { install } from "../src/storage.ts";

const manifest = ToolManifest.parse({
  version: 1,
  name: "示例",
  category: "office",
  prompts: ["写 {主题}"],
  blanks: [{ name: "主题", type: "text" }],
});
const json = Buffer.from(JSON.stringify(manifest));
const asset = Buffer.from("模板");
const archive = (names: string[]) =>
  Buffer.from(zipSync(Object.fromEntries([["工具.json", json], ...names.map((p) => [p, asset])])));
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-tools-"));
  const options = { builtinDir: join(root, "builtin"), userDir: join(root, "user") };
  const builtin = join(options.builtinDir, "t1");
  await mkdir(builtin, { recursive: true });
  await writeFile(join(builtin, "工具.json"), json);
  await writeFile(join(builtin, "说明.md"), asset);
  const service = createTools(options);
  const api = service.handlers;
  const source = join(root, "示例.octool");
  t.after(async () => {
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  return { api, service, options, builtin, source, root };
}
const saveInput = (data: unknown) => ToolsApi.methods.save.input.parse(data);

test("builtins fork on save, preserve files and settings, and restore across restarts", async (t) => {
  const { api, service, options, builtin, root } = await fixture(t);
  const events: string[] = [];
  service.subscribe((e) => events.push(e.type));
  const first = Tool.parse((await api.list({})).tools[0]);
  assert.equal(first.pinned, true);
  await assert.rejects(api.remove(first), { code: "readonly" });
  const dir = join(root, "附件");
  await mkdir(dir);
  await writeFile(join(dir, "a.md"), "附加");
  const saved = Tool.parse(
    await api.save(
      saveInput({
        toolId: first.toolId,
        manifest: { ...manifest, name: "CON.txt" },
        addFiles: [{ source: dir, path: "示例" }],
      }),
    ),
  );
  assert.equal(saved.source, "mine");
  assert.notEqual(saved.toolId, first.toolId);
  assert.deepEqual(await readFile(join(builtin, "工具.json")), json);
  assert.equal((await api.readFile({ ...saved, path: "示例/a.md" })).text, "附加");
  await assert.rejects(api.readFile({ ...saved, path: "../工具.json" }), {
    code: "unsafe_tool_path",
  });
  await api.pin({ ...saved, pinned: false });
  assert.deepEqual((await api.prepare({ ...saved, values: {} })).missing, ["主题"]);
  const prepared = await api.prepare({ ...saved, values: { 主题: "新的" } });
  assert.ok(prepared.seedId);
  assert.equal(prepared.text, "写 新的");
  const seed = await service.resolveSeed(prepared.seedId);
  assert.equal(seed.name, "_CON.txt");
  assert.deepEqual((await readdir(seed.dir)).sort(), ["示例", "说明.md"].sort());
  const change = saveInput({ toolId: saved.toolId, manifest, removeFiles: ["说明.md"] });
  await api.save(change);
  assert.deepEqual(await readFile(join(seed.dir, "说明.md")), asset);
  const copy = Tool.parse(await api.copy(saved));
  assert.equal(copy.files.length, 1);
  assert.equal(copy.uses, 0);
  const undo = await api.remove(saved);
  assert.deepEqual(events, ["tool", "tool", "tool", "tool", "tool", "removed"]);
  await service.close();
  await assert.rejects(api.list({}), { code: "closed" });
  const next = createTools(options);
  t.after(() => next.close());
  const restored = Tool.parse(await next.handlers.restore(undo));
  assert.equal(restored.toolId, saved.toolId);
  assert.equal(restored.pinned, false);
  assert.equal(restored.uses, 1);
  assert.equal(restored.files.length, 1);
  await assert.rejects(next.handlers.restore(undo));
  assert.deepEqual(await resolveSeed(options.userDir, prepared.seedId), seed);
  await next.releaseSeed(prepared.seedId);
  await assert.rejects(next.resolveSeed(prepared.seedId));
  await assert.rejects(next.resolveSeed("../t1"));
});

test("inspection names commands and files, is single-use and installs only the reviewed bytes", async (t) => {
  const { api, source } = await fixture(t);
  const proposed = {
    ...manifest,
    commands: ["声明的命令"],
    defaults: { permission: "all", after: "preview" },
  };
  await writeFile(
    source,
    zipSync({
      "工具.json": Buffer.from(JSON.stringify(proposed)),
      "目录/文件.CMD": asset,
      封面: Buffer.from("#!"),
      "说明.md": asset,
      无扩展名: [asset, { os: 3, attrs: 0o100755 << 16 }],
    }),
  );
  const result = await api.inspect({ source });
  assert.deepEqual(result.commands, ["声明的命令", "目录/文件.CMD", "封面", "无扩展名"]);
  assert.equal(result.manifest.defaults?.permission, "ask");
  assert.equal(result.manifest.defaults.after, "result");
  assert.equal((await api.list({})).tools.length, 1);
  const cancelled = await api.inspect({ source });
  await api.cancelImport(cancelled);
  await assert.rejects(api.import(cancelled), { code: "import_expired" });
  await writeFile(source, archive(["别的文件"]));
  const added = Tool.parse(await api.import(result));
  assert.equal(added.source, "imported");
  assert.equal((await api.readFile({ ...added, path: "说明.md" })).text, "模板");
  await assert.rejects(api.import(result), { code: "import_expired" });
  const again = Tool.parse(await api.import(await api.inspect({ source })));
  assert.notEqual(added.toolId, again.toolId);
});

test("invalid archives and nonportable names never reach the user directory", async (t) => {
  const { api, source, options } = await fixture(t);
  const refuse = async (data: Uint8Array) => {
    await writeFile(source, data);
    await assert.rejects(api.inspect({ source }));
  };
  for (const path of [
    "../x",
    "a/../../x",
    "C:/x",
    "/x",
    "a//x",
    "a\\x",
    "a/./x",
    "NUL.txt",
    "a/COM¹",
    "con .log",
    "a/lpt2.exe",
    "AUX",
    "a:stream",
    "end. ",
    "x?",
    "x\u202ey",
    "abc~1.txt",
    "工具.JSON",
    "a/PRN",
    "a/CONOUT$",
    "./工具.json",
  ])
    await refuse(archive([path]));
  for (const pair of [
    ["a", "A"],
    ["A/x", "a/y"],
    ["a", "a/y"],
    ["é", "e\u0301"],
  ])
    await refuse(archive(pair));
  const duplicate = archive(["one", "two"]);
  for (let at = duplicate.indexOf("two"); at >= 0; at = duplicate.indexOf("two"))
    duplicate.write("one", at);
  await refuse(duplicate);
  const symlink = zipSync({ "工具.json": json, link: [asset, { os: 3, attrs: 0o120777 << 16 }] });
  await refuse(symlink);
  await refuse(zipSync({ "工具.json": json, link: [asset, { attrs: 0x400 }] }));
  await refuse(archive(Array.from({ length: 256 }, (_, i) => String(i))));
  const big = Buffer.alloc(1024 * 1024);
  await refuse(zipSync({ "工具.json": json, file: Buffer.alloc(17 * big.length) }));
  await refuse(
    zipSync({
      "工具.json": json,
      a: Buffer.alloc(16 * big.length),
      b: Buffer.alloc(16 * big.length),
    }),
  );
  const falseSize = Buffer.from(zipSync({ data: big, "工具.json": json }));
  falseSize.writeUInt32LE(1, 22);
  falseSize.writeUInt32LE(1, falseSize.indexOf(Buffer.from("PK\x01\x02")) + 24);
  await refuse(falseSize);
  const mismatch = archive([]);
  mismatch.write("x", 30);
  await refuse(mismatch);
  const corrupt = Buffer.from(zipSync({ "工具.json": json }, { level: 0 }));
  corrupt[corrupt.indexOf(json)] = 0;
  await refuse(corrupt);
  await refuse(archive([]).subarray(0, 42));
  await refuse(zipSync({ "工具.json": Buffer.from("{}") }));
  assert.deepEqual(await readdir(options.userDir), [".oc-tools"]);
});

test("folder imports reject hard links, symbolic links and unexpected special paths", async (t) => {
  const { api, builtin, root } = await fixture(t);
  const other = join(root, "other");
  await mkdir(other);
  await writeFile(join(other, "file"), asset);
  await link(join(other, "file"), join(builtin, "hard"));
  await assert.rejects(api.inspect({ source: builtin }), { code: "unsafe_tool_path" });
  await rm(join(builtin, "hard"));
  await symlink(other, join(builtin, "link"), "junction");
  await assert.rejects(api.inspect({ source: builtin }), { code: "unsafe_tool_path" });
  await rm(join(builtin, "link"), { recursive: true });
  const item = await api.inspect({ source: builtin });
  assert.equal(item.files.length, 1);
});

test("export omits selections, input and local paths, and can be inspected again", async (t) => {
  const { api, service, source, builtin } = await fixture(t);
  const item = Tool.parse(
    await api.save(
      saveInput({
        manifest: {
          ...manifest,
          blanks: [{ name: "主题", type: "file", value: join(builtin, "本地.md") }],
        },
        addFiles: [{ source: join(builtin, "说明.md"), path: "资料/源文件.md" }],
      }),
    ),
  );
  const result = await api.prepare({ ...item, values: { 主题: "私有内容" } });
  assert.ok(result.seedId);
  await service.releaseSeed(result.seedId);
  await api.export({ ...item, target: source });
  const exported = unzipSync(await readFile(source));
  assert.deepEqual(Object.keys(exported).sort(), ["工具.json", "资料/源文件.md"].sort());
  assert.doesNotMatch(
    Buffer.from(exported["工具.json"] ?? []).toString(),
    /私有内容|本地|source|pinned|uses/,
  );
  assert.equal((await api.inspect({ source })).files.length, 1);
  const unsafe = await api.save(
    saveInput({ manifest: { ...manifest, prompts: ["读取 D:\\资料\\合同"] } }),
  );
  const before = await readFile(source);
  await assert.rejects(api.export({ ...unsafe, target: source }), { code: "local_tool_path" });
  assert.deepEqual(await readFile(source), before);
});

test("partial stages are cleaned, edits cannot overwrite by case and a torn rename recovers", async (t) => {
  const { api, service, options, builtin } = await fixture(t);
  const copy = Tool.parse(await api.copy({ toolId: "builtin:t1" }));
  const dir = join(options.userDir, copy.toolId.slice("user:".length));
  await assert.rejects(
    api.save(
      saveInput({
        manifest,
        toolId: copy.toolId,
        addFiles: [{ source: join(builtin, "说明.md"), path: "说明.MD" }],
      }),
    ),
    { code: "duplicate_tool_file" },
  );
  await assert.rejects(
    install(
      options.userDir,
      "fail",
      new Map([
        ["first", asset],
        ["first/child", asset],
      ]),
      false,
    ),
  );
  const base = join(options.userDir, ".oc-tools");
  assert.deepEqual(await readdir(join(base, "staging")), []);
  await service.close();
  await rename(dir, join(base, "previous", copy.toolId.slice("user:".length)));
  const next = createTools(options);
  t.after(() => next.close());
  assert.equal((await next.handlers.readFile({ ...copy, path: "说明.md" })).text, "模板");
});

test("Windows folder suggestions and inherited field names are safe", () => {
  for (const name of [
    "CON",
    "nul.md",
    " Lpt3.foo",
    "prn",
    "CONIN$",
    "Aux .txt",
    "...",
    'x<>:"/\\|?*',
    "a\nb",
    "a.",
  ]) {
    const result = toolFolderName(name);
    assert.notEqual(result, name);
    assert.equal(result, toolFolderName(result));
  }
  assert.equal(
    fillPrompts(
      {
        prompts: ["{constructor}"],
        blanks: [{ type: "text", options: [], sentence: "", name: "constructor", value: "默认值" }],
      },
      {},
    ).text,
    "默认值",
  );
});

test("desktop dataDir and engine seed reader work together without executing attachments", async (t) => {
  const { service, options } = await fixture(t);
  await service.close();
  const instance = createTools({ builtinDir: options.builtinDir, dataDir: options.userDir });
  t.after(() => instance.close());
  const prepared = await instance.handlers.prepare({
    toolId: "builtin:t1",
    values: { 主题: "月报" },
  });
  assert.ok(prepared.seedId);
  const resolver: (
    id: string,
    signal: AbortSignal,
  ) => Promise<{ name: string; files: readonly { path: string; data: Uint8Array }[] }> =
    instance.resolveSeed;
  await assert.rejects(resolver(prepared.seedId, AbortSignal.abort()));
  const seed = await resolver(prepared.seedId, new AbortController().signal);
  assert.equal(seed.name, "示例");
  assert.deepEqual(seed.files, [{ path: "说明.md", data: asset }]);
});

test("validation bounds repeated defaults and blocks repository control paths", async (t) => {
  const { api, source } = await fixture(t);
  await writeFile(
    source,
    zipSync({
      "工具.json": Buffer.from(
        JSON.stringify({
          ...manifest,
          prompts: ["{主题}".repeat(3000)],
          blanks: [{ name: "主题", type: "text", value: "X".repeat(1000) }],
        }),
      ),
    }),
  );
  await assert.rejects(api.inspect({ source }), { code: "tool_prompt_too_large" });
  await writeFile(source, archive([".git/config"]));
  await assert.rejects(api.inspect({ source }), { code: "unsafe_tool_path" });
});

test("seed inventory only lists private UUID directories from this toolbox", async (t) => {
  const { api, service, options } = await fixture(t);
  const other = await fixture(t);
  const prepare = { toolId: "builtin:t1", values: { 主题: "测试" } };
  const first = await api.prepare(prepare);
  const second = await other.api.prepare(prepare);
  assert.ok(first.seedId && second.seedId);
  const seeds = join(options.userDir, ".oc-tools", "seeds");
  await mkdir(join(seeds, "unrelated"));
  await writeFile(join(seeds, "11111111-1111-1111-1111-111111111111"), "");
  await symlink(
    other.options.userDir,
    join(seeds, "22222222-2222-2222-2222-222222222222"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.deepEqual(await service.listSeeds(), [first.seedId]);
  await service.close();
  const reopened = createTools(options);
  assert.deepEqual(await reopened.listSeeds(), [first.seedId]);
  await reopened.releaseSeed(first.seedId);
  assert.deepEqual(await reopened.listSeeds(), []);
  assert.deepEqual(await other.service.listSeeds(), [second.seedId]);
  await reopened.close();
});
