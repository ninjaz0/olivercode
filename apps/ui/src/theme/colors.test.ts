import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { palette, preset } from "@olivercode/appearance";

const src = resolve(import.meta.dirname, "..");
const literal =
  /#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|(?:color|background(?:-color)?|fill|stroke)\s*:\s*["']?(?:black|white|red|green|blue|yellow|purple|gray|orange)\b/i;
test("扫描所有应用样式和渲染代码，颜色要通过调色板", () => {
  const found: string[] = [];
  for (const path of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    const file = path.replaceAll("\\", "/");
    if (
      file === "styles/prototype.css" ||
      file.startsWith("mock/") ||
      file.includes(".test.") ||
      !/\.(?:css|tsx?|svg)$/.test(file)
    )
      continue;
    const lines = readFileSync(join(src, path), "utf8").split("\n");
    for (const [i, line] of lines.entries())
      if (literal.test(line)) found.push(`${file}:${i + 1} ${line.trim()}`);
  }
  assert.deepEqual(found, []);
});
test("原型保留的颜色逐组核对，新增的固定色必须说明用途或覆盖", () => {
  const css = readFileSync(join(src, "styles/prototype.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const overrides = readFileSync(join(src, "theme/theme.css"), "utf8");
  const vars = palette(preset("default", "light"), {}, "default").vars;
  // Only the swatch border, masks, shadows, native chrome and the simulated
  // webpage, phone, QR and notification artwork have their own fixed colors.
  const artwork = /^\.(?:lights|web|desk|dbar|picking|wrp|wg|qrc|phn2?|phw|lock|spin|ths)\b/;
  const mapped = new Map([
    [".ok, .bad", ".ok"],
    [".cb", ".cb"],
    [".send", ".send"],
    [".cl .cm-b", ".cm-b"],
    [".tic", ".tic"],
    [".btn.p", ".btn.p"],
    [".btn.r", ".btn.r"],
    [".sw:after", ".sw:after"],
    ['.seg button[aria-pressed="true"]', ".seg button"],
    [":is(.pop, .sheet, .pal)", ".pop"],
    [".need pre", ".need pre"],
    [".log pre", ".log pre"],
    ["::highlight(find)", "::highlight(find)"],
    ["::highlight(findc)", "::highlight(findc)"],
  ]);
  const unknown: string[] = [];
  for (const [, raw, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!raw || !body || !literal.test(body)) continue;
    const selector = raw
      .trim()
      .replace(/\s+/g, " ")
      .replace(/^\.win\[data-theme="dark"\]\s+/, "");
    if (artwork.test(selector)) continue;
    if (selector === ".win" || selector === '.win[data-theme="dark"]') {
      for (const [, name, val] of body.matchAll(/(--[\w-]+):([^;]+);/g)) {
        if (
          name &&
          val &&
          literal.test(val) &&
          !(name in vars) &&
          !["--pop", "--scrim"].includes(name)
        )
          unknown.push(name);
      }
    } else if (!overrides.includes(mapped.get(selector) ?? selector)) unknown.push(selector);
  }
  assert.deepEqual(unknown, []);
});
