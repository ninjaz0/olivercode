import assert from "node:assert/strict";
import test from "node:test";
import { isRescue, rescueChord } from "@olivercode/appearance";
import { ConfigOption, ShortcutFile } from "@olivercode/contracts";
import {
  assign,
  changes,
  chordOf,
  conflicts,
  defaults,
  legal,
  problem,
  resolveBindings,
  sendLayout,
} from "./bindings.ts";
import { configShortcut } from "./config.ts";
import { commonOwners } from "./owners.ts";
import { byId, type ShortcutId, shortcuts } from "./table.ts";

function entry(id: ShortcutId) {
  const row = byId.get(id);
  assert.ok(row);
  return row;
}
const event = {
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  key: "k",
  code: "KeyK",
};
test("两个平台和旧发送偏好的默认值都无冲突", () => {
  for (const mac of [false, true])
    for (const sendKey of ["enter", "mod_enter"] as const) {
      const { valid, map } = resolveBindings(mac, { sendKey });
      assert.equal(valid, true);
      assert.equal(Object.keys(map).length, shortcuts.length);
      assert.deepEqual(changes(map, map), {});
      assert.notEqual(map.send, map.background);
    }
});
test("改键和撤销只影响本平台，新增操作仍有默认值，显示与触发一起变", () => {
  const win = defaults(false);
  const swapped = assign(win, entry("new"), "Ctrl+K", false, true);
  assert.ok(swapped);
  const patch = changes(win, swapped);
  assert.deepEqual(patch, { new: "Ctrl+K", search: "Ctrl+N" });
  const settings = { sendKey: "enter" as const, shortcuts: { win: patch } };
  const keys = resolveBindings(false, settings);
  assert.equal(keys.match(event, "new"), true);
  assert.equal(keys.match(event, "search"), false);
  assert.equal(keys.map.plan, win.plan);
  assert.deepEqual(keys.keys("new"), ["Ctrl", "K"]);
  assert.deepEqual(resolveBindings(true, settings).keys("new"), ["⌘", "N"]);
  const reset = assign(swapped, entry("new"), "Ctrl+N", false, true);
  assert.deepEqual(reset, win);
});
test("同键仅在互斥区域复用，互换与替换区分，取消绑定后不再触发", () => {
  const win = defaults(false);
  assert.deepEqual(conflicts(win, entry("background"), "Ctrl+Enter"), []);
  assert.deepEqual(conflicts(win, entry("saveFile"), "Ctrl+S"), []);
  assert.deepEqual(
    conflicts(win, entry("new"), "Ctrl+S").map((c) => c.id),
    ["stash", "saveFile"],
  );
  const next = assign(win, entry("new"), "Ctrl+S", false);
  assert.ok(next);
  assert.equal(next.saveFile, null);
  assert.equal(next.stash, null);
  const keys = resolveBindings(false, { sendKey: "enter", shortcuts: { win: { search: null } } });
  assert.equal(keys.match(event, "search"), false);
  assert.deepEqual(keys.keys("search"), []);
});
test("组合输入、AltGr、长按和死键不会触发；标点和布局用物理键", () => {
  for (const mods of [
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
    { key: "Process" },
    { key: "Dead" },
    { getModifierState: () => true },
  ])
    assert.equal(chordOf({ ...event, ...mods }), "");
  assert.equal(chordOf({ ...event, key: "，", code: "Comma" }), "Ctrl+,");
  assert.equal(
    chordOf({ ...event, key: "∑", metaKey: true, ctrlKey: false, altKey: true, code: "KeyW" }),
    "Meta+Alt+W",
  );
});
test("拒绝保留键、危险导入与错误组合，保留安全的关闭面板键", () => {
  for (const chord of [
    "Ctrl+W",
    "Ctrl+Q",
    "Alt+F4",
    "Ctrl+C",
    "Ctrl+V",
    "Ctrl+Shift+F8",
    "Ctrl+Shift+Escape",
    "Meta+K",
    "Shift+Enter",
    "Ctrl+Ctrl+N",
    "A",
    "Ctrl++N",
    "Shift+Ctrl+K",
    "Ctrl+F27",
  ])
    assert.ok(problem("new", chord, false), chord);
  assert.equal(problem("close", "Ctrl+W", false), undefined);
  assert.equal(problem("termNew", "Ctrl+B", false), "system");
  assert.equal(problem("allow", "F2", true), "approve");
  assert.equal(problem("allow", "Meta+Shift+J", true), undefined);
  assert.equal(problem("remove", "Enter", true), "unsupported");
  assert.equal(legal({ ...defaults(false), something: "Ctrl+E" }, false), false);
  const bad = resolveBindings(false, { sendKey: "enter", shortcuts: { win: { allow: "Enter" } } });
  assert.equal(bad.valid, false);
  assert.equal(bad.map.allow, "Ctrl+Enter");
  const data = { version: 1, platform: "win", bindings: defaults(false) };
  assert.deepEqual(ShortcutFile.parse(data), data);
  for (const broken of [
    { ...data, platform: "unknown" },
    { ...data, version: 2 },
    { ...data, bindings: { new: "x".repeat(65) } },
    { ...data, bindings: { search: 0 } },
  ])
    assert.equal(ShortcutFile.safeParse(broken).success, false);
});

test("国内常用全局键只提醒，QQ 截图不再停用样式，救援键单独保留", () => {
  for (const [key, app] of [
    ["Ctrl+Alt+A", "QQ"],
    ["Ctrl+Alt+W", "微信"],
    ["Ctrl+Shift+A", "钉钉"],
    ["Ctrl+Shift+X", "飞书"],
    ["Ctrl+Alt+E", "企业微信"],
    ["Ctrl+Space", "搜狗"],
    ["Ctrl+Shift+F", "微软拼音"],
  ] as const) {
    assert.ok(commonOwners(key, false)?.includes(app), key);
    assert.equal(problem("new", key, false), undefined, key);
  }
  assert.equal(commonOwners(rescueChord, false), undefined);
  assert.equal(commonOwners(rescueChord, true), undefined);
  assert.equal(problem("new", rescueChord, true), "system");
  const held = { type: "keyDown", control: true, shift: true, alt: false, meta: false, code: "F8" };
  assert.ok(isRescue(held));
  for (const change of [
    { code: "KeyA", shift: false, alt: true },
    { type: "keyUp" },
    { meta: true },
    { isComposing: true },
    { isAutoRepeat: true },
    { alt: true },
  ])
    assert.ok(!isRescue({ ...held, ...change }));
});

test("简易发送键切换保留自选后台发送键，列明其他冲突再确认", () => {
  const map = { ...defaults(false), background: "Ctrl+I", new: "Ctrl+Enter" };
  const { next, moved } = sendLayout(map, false, "mod_enter");
  assert.deepEqual(
    moved.map((row) => row.id),
    ["new"],
  );
  assert.equal(next.new, null);
  assert.equal(map.new, "Ctrl+Enter");
  assert.equal(next.background, "Ctrl+I");
  assert.equal(next.allow, "Ctrl+Enter");
  assert.ok(legal(next, false));
  assert.deepEqual(sendLayout(defaults(true), true, "mod_enter").next, defaults(true, "mod_enter"));
});
test("按可用菜单次序选模型、切换 AI 和调整思考强度，不提交越界值", () => {
  const options = ["model", "thought_level"].map((category) =>
    ConfigOption.parse({
      id: category,
      name: category,
      category,
      type: "select",
      currentValue: "one",
      options: [
        { group: "first", name: "首组", options: [{ name: "甲", value: "one" }] },
        { name: "乙", value: "two" },
      ],
    }),
  );
  const apply = (id: ShortcutId) =>
    configShortcut(
      (c) => c === id,
      options,
      { thought_level: "two" },
      ["first", "second", "third"],
      "first",
    );
  assert.deepEqual(apply("model2"), { option: options[0], value: "two" });
  assert.equal(apply("model9"), undefined);
  assert.deepEqual(apply("effortDown"), { option: options[1], value: "one" });
  assert.equal(apply("effortUp"), undefined);
  assert.deepEqual(apply("prevAgent"), { agent: "third" });
  assert.deepEqual(apply("nextAgent"), { agent: "second" });
  assert.equal(
    configShortcut((c) => c === "nextAgent", [], {}, ["first"], "first"),
    undefined,
  );
});
test("翻问和编辑排队的上一句按输入焦点区分，回到最新消息可以改键", () => {
  const map = defaults(false);
  assert.equal(map.editQueued, "Alt+ArrowUp");
  assert.equal(map.prevTurn, map.editQueued);
  assert.deepEqual(conflicts(map, entry("prevTurn"), map.prevTurn), []);
  assert.equal(map.lastTurn, "Alt+End");
  assert.ok(assign(map, entry("lastTurn"), "Ctrl+End", false));
});

test("终端内外按焦点复用默认键，终端改键互换、解除和保留组合独立于其他区域", () => {
  for (const mac of [false, true]) {
    const mod = mac ? "Meta" : "Ctrl";
    const base = defaults(mac);
    assert.equal(base.termNew, base.reopen);
    assert.equal(base.termFind, base.find);
    assert.equal(base.termSplit, base.effort);
    assert.equal(base.termClose, `${mod}+Shift+W`);
    assert.equal(base.termPrev, `${mod}+Shift+PageUp`);
    assert.equal(base.termAction9, "Alt+9");
    assert.equal(base.termPageUp, "Shift+PageUp");
    assert.deepEqual(
      conflicts(base, entry("termNew"), base.termVertical ?? null).map((c) => c.id),
      ["termVertical"],
    );
    const swapped = assign(base, entry("termNew"), base.termVertical ?? null, mac, true);
    assert.equal(swapped?.termVertical, base.termNew);
    assert.equal(swapped?.reopen, base.reopen);
    const next = assign(base, entry("termFind"), null, mac);
    assert.equal(next?.find, base.find);
    assert.equal(next?.termFind, null);
    assert.equal(problem("termAction1", "Ctrl+B", mac), "system");
    assert.equal(problem("termAction1", "Ctrl+C", mac), "system");
    assert.equal(problem("new", "Meta+Shift+W", mac), "system");
  }
});
