import assert from "node:assert/strict";
import test from "node:test";
import { shortcutKeys, shortcuts } from "../../app/shortcuts.ts";
import { applyAction } from "./actions.ts";
import { bytes, navigation, search, sectionOf, shorter } from "./catalog.ts";
import { baseName, operationFor, pathKey } from "./operations.ts";
import { sections } from "./text.ts";

test("保留期缩短需要确认，一直留着是最长期限", () => {
  for (const old of [0, 7, 30, 90]) {
    for (const next of [0, 7, 30, 90]) {
      assert.equal(shorter(old, next), (next || Infinity) < (old || Infinity));
    }
  }
});

test("列出已实现的分区，原型入口和未知入口都能定位", () => {
  const keys = navigation.flatMap((g) => g.items.map(([key]) => key));
  assert.deepEqual(keys, Object.keys(sections));
  assert.equal(keys.length, 25);
  assert.equal(sectionOf("pair"), "remote");
  assert.equal(sectionOf("s_env"), "remote");
  assert.equal(sectionOf("s_vaults"), "vaults");
  assert.equal(sectionOf("s_sec"), "vaults");
  assert.equal(sectionOf("s_mcp"), "mcp");
  assert.equal(sectionOf("s_web"), "web");
  assert.equal(sectionOf("s_dev"), "dev");
  assert.equal(sectionOf("s_git"), "git");
  assert.equal(sectionOf("s_health"), "health");
  assert.equal(sectionOf("s_project"), "project");
  assert.equal(sectionOf("s_issues"), "issues");
  assert.equal(sectionOf("s_wt"), "wt");
  assert.equal(sectionOf("s_voice"), "voice");
  assert.equal(sectionOf("sgen"), "general");
  assert.equal(sectionOf("slook"), "look");
  assert.equal(sectionOf("s_proj"), "proj");
  assert.equal(sectionOf("ai/import"), "ai");
  assert.equal(sectionOf("ai/agent/custom-tool"), "ai");
  assert.equal(sectionOf("addai"), "ai");
  assert.equal(sectionOf("saic"), "ai");
  assert.equal(sectionOf("constructor"), "general");
});

test("从分区、组名、当前值和命令里搜索，保留原控件，兼容全角和大小写", () => {
  const rows = [
    { id: "1", text: "代码自动换行" },
    { id: "2", text: "字体 Cascadia Mono" },
  ];
  const groups = Object.fromEntries(Object.keys(sections).map((key) => [key, []]));
  groups.look = [{ label: "文字", rows }];
  groups.proj = [{ label: "常用操作", rows: [{ id: "3", text: "npm run test" }] }];
  assert.equal(search(groups, " 自动 ")[0].rows[0], rows[0]);
  assert.equal(search(groups, "ＣＡＳＣＡＤＩＡ")[0].rows[0], rows[1]);
  assert.equal(search(groups, "NPM RUN")[0].key, "proj");
  for (const q of ["外观", "文字"]) assert.deepEqual(search(groups, q)[0].rows, rows);
  assert.deepEqual(search(groups, "<style>"), []);
});

test("Windows 盘符、扩展路径和 UNC 的计数兼容大小写，POSIX 保持原样", () => {
  assert.equal(baseName("D:\\资料\\周报\\"), "周报");
  assert.equal(baseName("/"), "/");
  assert.equal(pathKey("D:\\Docs\\周报\\"), pathKey("d:/docs/周报"));
  assert.equal(pathKey("\\\\?\\D:\\DOCS"), pathKey("D:\\Docs"));
  assert.equal(pathKey("\\\\?\\UNC\\NAS\\Docs"), pathKey("\\\\nas\\docs\\"));
  assert.notEqual(pathKey("/volume/Docs"), pathKey("/volume/docs"));
});

test("常用操作不覆盖别处的修改，新增不超过合同上限", () => {
  const a = { actionId: "a", name: "检查", command: "test", openPreview: false };
  const b = { ...a, actionId: "b" };
  const edited = { ...a, command: "echo 新命令", openPreview: true };
  const list = [a, b];
  assert.deepEqual(applyAction(list, a, edited), [edited, b]);
  assert.deepEqual(applyAction(list, a, undefined), [b]);
  assert.deepEqual(applyAction([b], undefined, a), [b, a]);
  assert.equal(applyAction([edited, b], a, undefined), undefined);
  assert.equal(applyAction([b], a, edited), undefined);
  assert.equal(applyAction(list, undefined, a), undefined);
  assert.equal(
    applyAction(
      Array.from({ length: 50 }, (_, i) => ({ ...b, actionId: String(i) })),
      undefined,
      a,
    ),
    undefined,
  );
  assert.deepEqual(list, [a, b]);
});

test("保存失败释放按钮，可再次保存，状态同步给订阅者", async () => {
  const owner = {};
  const op = operationFor(owner);
  const changes = [];
  const stop = op.subscribe(() => changes.push(op.pending()));
  await assert.rejects(
    op.run(async () => {
      throw new Error("unavailable");
    }),
  );
  assert.equal(await operationFor(owner).run(async () => {}), true);
  stop();
  assert.deepEqual(changes, [true, false, true, false]);
});

test("占用空间按实际字节换算，130 条快捷键使用当前平台的修饰键", () => {
  assert.equal(bytes(0), "0 B");
  assert.equal(bytes(412 * 1024 ** 2), "412 MB");
  assert.equal(bytes(1.25 * 1024 ** 3), "1.3 GB");
  assert.equal(new Set(shortcuts.map((s) => s.id)).size, 130);
  assert.deepEqual(shortcutKeys("settings", true), ["⌘", ","]);
  assert.deepEqual(shortcutKeys("allow", false), ["Ctrl", "↵"]);
});
