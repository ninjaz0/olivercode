/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { archive } from "./archive.ts";
import { cell, delimited, page, rangeOf } from "./grid.ts";
import { workbook } from "./xlsx.ts";
import { resolvePart, xml } from "./xml.ts";

function fixture(items: [string, string, number?, number?][]) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const directory: Buffer<ArrayBuffer>[] = [];
  let offset = 0;
  for (const [name, value, fake, mode] of items) {
    const raw = Buffer.from(value),
      path = Buffer.from(name),
      encoded = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(encoded.length, 18);
    local.writeUInt32LE(fake ?? raw.length, 22);
    local.writeUInt16LE(path.length, 26);
    const meta = Buffer.alloc(46);
    meta.writeUInt32LE(0x02014b50);
    local.copy(meta, 6, 4, 30);
    meta.writeUInt16LE(mode ?? 0, 40);
    meta.writeUInt32LE(offset, 42);
    directory.push(meta, path);
    parts.push(local, path, new Uint8Array(encoded));
    offset += local.length + path.length + encoded.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([...parts, ...directory, end]);
}

test("ZIP 只在点开编号时解包，拒绝链接、路径歧义、高比例和谎报长度", async () => {
  const zip = await archive(
    fixture([
      ["../文件", "a"],
      ["清单", "first"],
      ["清单", "second"],
      ["链接", "x", 1, 0xa000],
      ["假大小", "x".repeat(1000), 1],
      ["高比例", "0".repeat(100000)],
    ]),
  );
  for (const id of [0, 3, 4, 5]) await assert.rejects(zip.read(id));
  assert.throws(() => zip.named("清单"));
  assert.equal(new TextDecoder().decode(await zip.read(2)), "second");
  assert.equal(resolvePart("xl/workbook.xml", "../../external"), undefined);
  assert.equal(resolvePart("xl/workbook.xml", "https://example.invalid"), undefined);
  assert.throws(() => xml(new TextEncoder().encode("<!DOCTYPE a><a/>")));
});

test("Excel 隐藏表不作为首页，文本、补零格式、合并格和未计算标记", async () => {
  const book = await workbook(
    fixture([
      [
        "xl/workbook.xml",
        '<workbook><sheets><sheet name="隐藏" state="hidden" r:id="a"/><sheet name="销售" r:id="b"/></sheets></workbook>',
      ],
      [
        "xl/_rels/workbook.xml.rels",
        '<Relationships><Relationship Id="a" TargetMode="External" Target="https://example.invalid"/><Relationship Id="b" Target="worksheets/s1.xml"/></Relationships>',
      ],
      [
        "xl/styles.xml",
        '<styleSheet><numFmts><numFmt numFmtId="165" formatCode="000000"/></numFmts><cellXfs><xf numFmtId="165"/></cellXfs></styleSheet>',
      ],
      [
        "xl/worksheets/s1.xml",
        '<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>78</v></c><c r="B1"><v>0034567891011121314</v></c><c r="C1"><f>1+2</f></c></row></sheetData><mergeCell ref="A2:C2"/></worksheet>',
      ],
    ]),
  );
  assert.equal(book.first, 1);
  await assert.rejects(book.sheet(0));
  const grid = await book.sheet(book.first);
  const { rows, merges } = page(grid, rangeOf(cell("C2"), cell("A1")));
  assert.deepEqual(rows, [
    ["000078", "0034567891011121314", "未计算"],
    ["", "", ""],
  ]);
  assert.equal(merges[0]?.end.c, 2);
  assert.equal(delimited([["=1+2", "0005"]], true), "'=1+2\t0005");
});

test("文档和书籍仅提取本地正文，忽略宏、域、脚本、外部关系和加密资源", async () => {
  const { documentReader } = await import("./documents.ts");
  const doc = await documentReader(
    fixture([
      [
        "word/document.xml",
        '<w:document><w:p><w:t>单价</w:t><w:instrText>跳过</w:instrText><a:blip r:embed="external"/></w:p><w:object><w:p><w:t>跳过</w:t></w:p></w:object><w:tbl><w:tr><w:tc><w:p><w:t>006</w:t></w:p></w:tc></w:tr></w:tbl></w:document>',
      ],
      [
        "word/_rels/document.xml.rels",
        '<Relationships><Relationship Id="external" TargetMode="External" Target="file:///not-available"/></Relationships>',
      ],
      ["word/vbaProject.bin", "忽略"],
    ]),
    "账单.docm",
  );
  assert.deepEqual((await doc(0)).blocks, [
    { kind: "p", value: "单价" },
    { kind: "table", rows: [["006"]] },
  ]);
  const epub = await documentReader(
    fixture([
      ["META-INF/container.xml", '<container><rootfile full-path="EPUB/book.opf"/></container>'],
      [
        "EPUB/book.opf",
        '<package><item id="ch" href="chapter.xhtml"/><itemref idref="ch"/></package>',
      ],
      [
        "EPUB/chapter.xhtml",
        '<html><body><script>忽略</script><img src="https://example.invalid/1"/><p>标题</p></body></html>',
      ],
    ]),
    "手册.epub",
  );
  assert.deepEqual((await epub(0)).blocks, [{ kind: "p", value: "标题" }]);
  await assert.rejects(
    documentReader(fixture([["META-INF/encryption.xml", "blocked"]]), "受保护.epub"),
    /protected/,
  );
});

test("Notebook 不执行代码或 HTML 输出，单元格和 XML 层数有上限", async () => {
  const { notebook } = await import("./notebook.ts");
  const nb = await notebook(
    new Blob([
      JSON.stringify({
        cells: [
          {
            cell_type: "code",
            source: ["1+1"],
            outputs: [{ data: { "text/html": "<img>" } }, { data: { "text/plain": "原有值" } }],
          },
        ],
      }),
    ]),
  );
  const out = JSON.stringify((await nb(0)).blocks);
  assert.doesNotMatch(out, /<img>/);
  assert.match(out, /原有值/);
  await assert.rejects(
    notebook(new Blob([JSON.stringify({ cells: Array(1001).fill({}) })])),
    /limit/,
  );
  assert.throws(() => xml(new TextEncoder().encode("<p>".repeat(65) + "</p>".repeat(65))), /limit/);
});
