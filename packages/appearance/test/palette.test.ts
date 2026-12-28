import assert from "node:assert/strict";
import test from "node:test";
import { syntaxKeys, ThemeFile } from "@olivercode/contracts";
import {
  importTheme,
  jsonData,
  palette,
  parseCss,
  preset,
  presets,
  ratio,
  repair,
} from "../src/index.ts";

test("两种模式、全部主题、四种色觉和高对比度下，正文、代码、删除与同意可读", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const id of [...presets.map((p) => p.id), "bad"]) {
      for (const vision of ["normal", "protan", "deutan", "tritan", "mono"] as const) {
        for (const contrast of ["normal", "high"] as const) {
          const t = preset(id, mode);
          if (id === "bad")
            Object.assign(t, {
              background: "#888888",
              foreground: "#888888",
              accent: "#ffffff",
              sidebar: "#777777",
              syntax: { kw: "#888888" },
            });
          const { vars, worst, high } = palette(t, { contrast, vision, opacity: 100 }, id);
          const min = high ? 7 : 4.5;
          for (const name of [
            "ink",
            "ink2",
            "ink3",
            "blueink",
            "amberink",
            "greenink",
            "redink",
            "purple",
            ...syntaxKeys,
          ]) {
            assert.ok(
              ratio(vars[`--${name}`] ?? "", worst) >= min,
              JSON.stringify({ id, mode, vision, name, worst, vars }),
            );
          }
          for (const key of ["btn", "danger"])
            assert.ok(ratio(vars[`--${key}`] ?? "", "#ffffff") >= min);
          assert.ok(ThemeFile.safeParse(repair(t)).success);
        }
      }
    }
  }
});
test("JSONC 导入保留中文、语法、终端色和透明叠色，未支持的项不会载入", () => {
  const { theme, report } = importTheme(`{
 // test
 "name":"纸鸢","type":"dark","include":"../other.json",
 "colors":{"editor.background":"#000","foreground":"#fff8","editor.line":"red","terminal.ansiBlue":"#357",},
 "tokenColors":[{"scope":["keyword.control","unknown"], "settings":{"foreground":"#12ab34"}}],/*...*/
 }`);
  assert.equal(theme.foreground, "#888888");
  assert.equal(theme.syntax?.kw, "#12ab34");
  assert.equal(theme.terminal?.blue, "#335577");
  assert.deepEqual(report?.ignored, ["unknown", "editor.line", "include"]);
  assert.equal(theme.name, "纸鸢");
  assert.deepEqual(importTheme(JSON.stringify(theme)).theme, theme);
  assert.equal(jsonData('"https://example.invalid/*..."'), "https://example.invalid/*...");
  for (const bad of [
    '{"tokenColors":[]}',
    '{"colors":{"editor.background":"url(x)"}}',
    "/*",
    "[".repeat(40),
    "{bad}",
    " ".repeat(524289),
  ])
    assert.throws(() => importTheme(bad));
});
test("CSS 只生成固定组件变量，拒绝伪内容、全局选择器、联网、转义、重叠和嵌套", () => {
  assert.deepEqual(parseCss(".say {line-height: 1.8;} .me{border-radius: 8px}"), {
    "--user-reply-line-height": "1.8",
    "--user-bubble-border-radius": "8px",
  });
  for (const bad of [
    ".need{border-radius: 2px}",
    ".row{position:fixed}",
    ".me{background-color:url(x)}",
    ".say::before{content:'同意'}",
    ".say{opacity:0}",
    ".me{color:transparent}",
    ".me{background-color: var(--x)}",
    "@import 'x';",
    ".say{.me{font-weight:600}}",
    ".me{background-color:#ffffff!important}",
    ".me{border-radius:4px}x",
    ".say{font-\\77 eight:600}",
    ".row{line-height:2}",
  ])
    assert.throws(() => parseCss(bad));
});
test("交换文件的样式与配色分离，不能经 VS Code 文件或主题库自动启用", () => {
  const original = preset("pine", "light");
  const advancedCss = ".oc-say p { line-height: 1.8; }";
  const result = importTheme(JSON.stringify({ ...original, advancedCss }));
  assert.equal(result.advancedCss, advancedCss);
  assert.deepEqual(result.theme, original);
  assert.equal(
    importTheme(JSON.stringify({ colors: { "editor.background": "#111" }, advancedCss }))
      .advancedCss,
    undefined,
  );
  assert.throws(() => importTheme(JSON.stringify({ ...original, advancedCss: "x".repeat(16385) })));
});
