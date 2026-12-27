import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { blankNames, Tool } from "@olivercode/contracts";
import { unzipSync } from "fflate";
import { createTools } from "../src/index.ts";

test("all eleven builtins prepare and round-trip with only their own templates", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "octools-builtin-"));
  const builtinDir = resolve(import.meta.dirname, "../../../tools");
  const svc = createTools({ builtinDir, userDir: join(root, "user") });
  t.after(async () => {
    await svc.close();
    await rm(root, { recursive: true, force: true });
  });
  const api = svc.handlers;
  const tools = (await api.list({})).tools.map((raw) => Tool.parse(raw));
  assert.equal(tools.length, 11);
  assert.equal(tools.filter((x) => x.pinned).length, 4);
  for (const tool of tools) {
    const { manifest, toolId, files } = tool;
    assert.equal(tool.source, "builtin");
    assert.deepEqual(manifest.commands, []);
    assert.deepEqual(
      blankNames(manifest.prompts),
      manifest.blanks.map((b) => b.name),
    );
    const values = Object.fromEntries(manifest.blanks.map((b) => [b.name, b.value || "测试"]));
    const prepared = await api.prepare({ toolId, values });
    assert.deepEqual(prepared.missing, []);
    assert.equal(Boolean(prepared.seedId), !!files.length);
    if (prepared.seedId) {
      const { name, dir } = await svc.resolveSeed(prepared.seedId);
      assert.equal(name, manifest.name);
      for (const file of files) {
        const data = await readFile(join(dir, file.path));
        assert.equal(data.length, file.size);
        assert.ok(data.length > 0);
        assert.doesNotMatch(file.path, /\.(?:py|js|sh|bat|cmd|ps1|exe)$/i);
        if (file.path.endsWith(".html")) assert.doesNotMatch(data.toString(), /<script|\son\w+=/i);
      }
      await svc.releaseSeed(prepared.seedId);
    }
    const target = join(root, "export.octool");
    await api.export({ toolId, target });
    const inspected = await api.inspect({ source: target });
    assert.equal(inspected.manifest.name, manifest.name);
    assert.deepEqual(inspected.files, files);
    await api.cancelImport(inspected);
  }
});

test("Office templates have OOXML relationships, content and no macros", async () => {
  const root = resolve(import.meta.dirname, "../../../tools");
  for (const [path, part, content] of [
    ["t1/汇总模板.xlsx", "xl/worksheets/sheet1.xml", /SUMIF/],
    ["t2/公司模板.pptx", "ppt/slides/slide8.xml", /需要确认的事/],
    ["t3/纪要格式.docx", "word/document.xml", /下次再议/],
  ] as const) {
    const zip = unzipSync(await readFile(join(root, path)));
    assert.ok(zip["[Content_Types].xml"]);
    assert.ok(zip["_rels/.rels"]);
    assert.ok(!Object.keys(zip).some((item) => /vbaProject/i.test(item)));
    assert.match(new TextDecoder().decode(zip[part]), content);
  }
});
