import type { AppSettings } from "@olivercode/contracts";

const common = [
  "Microsoft YaHei UI",
  "Microsoft YaHei",
  "PingFang SC",
  "Songti SC",
  "SimSun",
  "KaiTi",
  "STKaiti",
  "STSong",
  "Noto Sans CJK SC",
  "Noto Serif CJK SC",
  "Source Han Sans SC",
  "Segoe UI",
  "Arial",
  "Helvetica Neue",
  "Georgia",
  "Verdana",
  "Cascadia Mono",
  "Cascadia Code",
  "Consolas",
  "Courier New",
  "Menlo",
  "Monaco",
  "SF Mono",
  "JetBrains Mono",
  "Fira Code",
  "Source Code Pro",
  "Noto Sans Mono CJK SC",
  "Sarasa Mono SC",
  "DejaVu Sans Mono",
  "Liberation Mono",
];
const system =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const mono =
  'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, "Noto Sans Mono CJK SC", monospace';
const checked = new Map<string, { present: boolean; mono: boolean }>();
const clean = (value: string) => /^[\p{L}\p{M}\p{N} ._-]{1,100}$/u.test(value);
export function fixedPitch(measure: (text: string, style: string) => number) {
  const step = measure("0", "400");
  return (
    step > 0 &&
    ["400", "600", "italic 400", "italic 600"].every((style) =>
      ["i", "M", "W", "0", " ", "#", "~", "|", "."].every(
        (ch) => Math.abs(measure(ch, style) - step) < 0.05,
      ),
    )
  );
}
function inspect(family: string) {
  const saved = checked.get(family);
  if (saved) return saved;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx || !clean(family)) return { present: false, mono: false };
  function measure(text: string, stack: string, style = "400") {
    if (!ctx) return 0;
    ctx.font = `${style} 32px ${stack}`;
    return ctx.measureText(text).width;
  }
  // A missing family resolves differently with serif, sans and mono fallbacks.
  const prefix = `"${family}", `;
  const present = ["iiiiWW09mM", "中英文混排，。"].some((text) => {
    const widths = ["serif", "sans-serif", "monospace"].map((f) => measure(text, prefix + f));
    return (
      new Set(widths).size === 1 &&
      ["serif", "sans-serif", "monospace"].some((f) => measure(text, f) !== widths[0])
    );
  });
  const result = {
    present,
    mono: present && fixedPitch((text, style) => measure(text, `${prefix}sans-serif`, style)),
  };
  checked.set(family, result);
  return result;
}
export function installedFonts(monospace: boolean, extra: string[] = []) {
  return [...new Set([...common, ...extra])].filter(
    (name) => clean(name) && (monospace ? inspect(name).mono : inspect(name).present),
  );
}
export function fontsFor(settings: AppSettings) {
  const fonts = settings.appearance?.fonts;
  const scale = { small: 0.93, normal: 1, large: 1.1 }[settings.textSize];
  function stack(name: string | undefined, base: string, strict = false) {
    return name && inspect(name).present && (!strict || inspect(name).mono)
      ? `"${name}", ${base}`
      : base;
  }
  const ui = stack(fonts?.ui?.family, system);
  const code = fonts?.code?.family ?? settings.codeFont;
  const terminal = stack(fonts?.terminal?.family ?? code, mono, true);
  const size = fonts?.terminal?.size ?? 12 * scale;
  return {
    terminal,
    size,
    vars: {
      "--scale": fonts?.ui?.size ? fonts.ui.size / 13 : scale,
      "--ui-family": ui,
      "--chat-family": stack(fonts?.chat?.family, ui),
      "--code-family": stack(code, mono),
      "--terminal-family": terminal,
      "--chat-size": `${fonts?.chat?.size ?? 14 * scale}px`,
      "--code-size": `${fonts?.code?.size ?? 12 * scale}px`,
      "--terminal-size": `${size}px`,
    },
  };
}
