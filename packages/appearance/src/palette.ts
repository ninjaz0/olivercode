import { type Appearance, syntaxKeys, type ThemeFile, terminalKeys } from "@olivercode/contracts";
export type Mode = ThemeFile["mode"];
export const presets = [
  { id: "default", light: ["#0b66dd", "#e6e8ed"], dark: ["#2b7ff0", "#0e0f11"] },
  { id: "pine", light: ["#1f7a4d", "#e3ebe6"], dark: ["#4ec58b", "#0d1712"] },
  { id: "warm", light: ["#a5622a", "#ece7e0"], dark: ["#e9a567", "#1b140f"] },
  { id: "iris", light: ["#6a4fc7", "#e9e6f2"], dark: ["#b29bfe", "#151122"] },
  { id: "contrast", light: ["#111111", "#ffffff"], dark: ["#ffffff", "#000000"] },
] as const;
export type Preset = (typeof presets)[number]["id"];
const black = "#000000",
  white = "#ffffff";
export const buttonInk = white;
const component = (color: string, i: number) =>
  Number.parseInt(color.slice(2 * i + 1, 2 * i + 3), 16);
export function mix(a: string, b: string, portion: number) {
  return (
    "#" +
    [0, 1, 2]
      .map((i) =>
        Math.round(component(a, i) * (1 - portion) + component(b, i) * portion)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
export function luminance(hex: string) {
  function linear(i: number) {
    const c = component(hex, i) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
}
export function ratio(one: string, other: string) {
  const a = luminance(one) + 0.05,
    b = luminance(other) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}
// Interpolate toward the more legible endpoint. Bisection preserves the hue
// and avoids rounding a channel back below the requested ratio.
export function readable(color: string, on: string, min = 4.5) {
  if (ratio(color, on) >= min) return color;
  const target = ratio(black, on) > ratio(white, on) ? black : white;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 10; i++) {
    const t = (lo + hi) / 2;
    if (ratio(mix(color, target, t), on) >= min) hi = t;
    else lo = t;
  }
  return mix(color, target, hi);
}
export function preset(id: string | undefined, mode: Mode): ThemeFile {
  const item = presets.find((p) => p.id === id) ?? presets[0];
  const [accent, canvas] = item[mode];
  const dark = mode === "dark";
  const standard = item.id === "default";
  const high = item.id === "contrast";
  return {
    version: 1,
    name: item.id,
    mode,
    accent,
    background: high
      ? canvas
      : standard
        ? dark
          ? "#17181b"
          : white
        : mix(canvas, dark ? "#505359" : white, dark ? 0.16 : 0.84),
    foreground: high ? (dark ? white : black) : dark ? "#f1f2f5" : "#17181c",
  };
}
const accents = {
  normal: ["#1f9d57", "#d23c2c", "#e07a10"],
  protan: ["#0067b1", "#b85600", "#846300"],
  deutan: ["#007194", "#ab4e00", "#936000"],
  tritan: ["#007368", "#bb285b", "#916800"],
  mono: ["#555555", "#242424", "#777777"],
} as const;
export function repair(theme: ThemeFile, high = false): ThemeFile {
  const { mode } = theme;
  const dark = mode === "dark";
  const ink = dark ? white : black;
  const surface = (v: string) => readable(v, ink, high ? 14 : 9);
  const background = surface(theme.background);
  const foreground = readable(theme.foreground, background, high ? 7 : 4.5);
  const accent = readable(theme.accent, white, high ? 7 : 4.5);
  return {
    ...theme,
    background,
    foreground,
    accent,
    ...(theme.sidebar && { sidebar: surface(theme.sidebar) }),
  };
}
export function palette(input: ThemeFile, options: Appearance = {}, builtin?: string) {
  const dark = input.mode === "dark";
  const high = options.contrast === "high" || builtin === "contrast";
  const { background: bg, foreground, sidebar } = repair(input, high);
  const end = dark ? white : black;
  const min = high ? 7 : 4.5;
  const surface = (value: string) => readable(value, end, high ? 9 : 6);
  const spec = presets.find((p) => p.id === builtin);
  const canvas = surface(spec?.[input.mode][1] ?? mix(bg, dark ? black : end, dark ? 0.32 : 0.09));
  const raise = surface(dark ? mix(bg, white, 0.015) : bg);
  const standard = spec?.id === "default" && !high;
  const bg2 = standard
    ? dark
      ? "#1c1d21"
      : "#f6f7f9"
    : surface(mix(bg, end, dark ? 0.034 : 0.038));
  const bg3 = standard
    ? dark
      ? "#2a2c31"
      : "#eceef2"
    : surface(mix(bg, end, dark ? 0.084 : 0.075));
  const bg4 = standard ? (dark ? "#383b42" : "#e0e3e9") : surface(mix(bg, end, dark ? 0.16 : 0.12));
  const colors: Record<string, string> = {
    bg,
    raise,
    canvas,
    bg2,
    bg3,
    bg4,
    sidebar: sidebar ?? raise,
    line: standard ? (dark ? "#303238" : "#dcdfe5") : mix(bg, end, high ? 0.53 : 0.15),
    line2: standard ? (dark ? "#27292e" : "#e9ebef") : mix(bg, end, high ? 0.4 : 0.09),
    edge: standard ? (dark ? "#474a54" : "#c6cbd5") : mix(bg, end, high ? 0.65 : 0.22),
    btn: readable(input.accent, white, min),
    danger: readable("#c53729", white, min),
    "on-btn": white,
    "on-danger": white,
  };
  const [green, red, amber] = accents[options.vision ?? "normal"];
  const marks = { green, red, amber, blue: input.accent, purple: dark ? "#b9a6ff" : "#6a4fc7" };
  const surfaces = [bg, bg2, bg3, bg4, canvas, raise, sidebar ?? raise];
  for (const [key, value] of Object.entries(marks)) {
    const back = surface(mix(bg, value, dark ? 0.17 : 0.09));
    colors[`${key}bg`] = back;
    surfaces.push(back);
  }
  // The background image is composited under a veil. Include the worst-case
  // pixel in text contrast calculations even when an image loads late.
  const amount =
    high || options.transparency === "off"
      ? 0
      : ((options.transparency === "less" ? 0.06 : 0.12) * (options.opacity ?? 60)) / 100;
  surfaces.push(mix(raise, end, amount));
  const worst = surfaces.reduce((a, b) => (ratio(a, end) < ratio(b, end) ? a : b));
  const text = (v: string) => readable(v, worst, min);
  const ink = text(foreground);
  Object.assign(colors, { ink, ink2: text(mix(ink, bg, 0.24)), ink3: text(mix(ink, bg, 0.37)) });
  for (const [key, value] of Object.entries(marks)) {
    colors[key] = readable(value, worst, 3);
    colors[`${key}ink`] = text(value);
  }
  colors.purple = text(marks.purple);
  colors.s0 = readable(input.accent, bg, 3);
  colors.s1 = readable(red, bg, 3);
  colors.s2 = readable(green, bg, 3);
  const syntax = dark
    ? ["#d598e8", "#9ccb8a", "#f0917c", "#e0b871", "#8f95a1", "#8bb4ff"]
    : ["#a626a4", "#2a7330", "#ab3d26", "#855900", "#666b77", "#2458c5"];
  for (const [i, k] of syntaxKeys.entries())
    colors[k] = text(input.syntax?.[k] ?? syntax[i] ?? ink);
  const term = input.terminal;
  const tm =
    term?.background ??
    (spec?.id === "default" ? (dark ? "#101114" : "#141518") : mix(bg, black, dark ? 0.3 : 0.9));
  const fg = readable(term?.foreground ?? "#dcdee5", tm, min);
  const ansi = [
    tm,
    fg,
    fg,
    "#252830",
    red,
    green,
    amber,
    input.accent,
    "#b272df",
    "#18babe",
    "#dcdee5",
    "#9297a3",
    "#ff9486",
    "#7fd19b",
    "#f2b866",
    "#8bb4ff",
    "#d598e8",
    "#67dedd",
    white,
  ];
  const terminal: Record<string, string> = {};
  for (const [i, k] of terminalKeys.entries()) {
    const value = term?.[k] ?? ansi[i] ?? fg;
    terminal[k] = k === "background" ? tm : readable(value, tm, k === "black" ? 1.3 : min);
  }
  Object.assign(colors, {
    tm,
    "tm-ink": fg,
    "tm-line": mix(tm, fg, 0.2),
    "tm-blue": terminal.brightBlue,
    "tm-green": terminal.brightGreen,
    "tm-red": terminal.brightRed,
    "tm-yellow": terminal.brightYellow,
    "tm-gray": terminal.brightBlack,
  });
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(colors)) vars[`--${name}`] = value;
  return { vars, terminal, canvas, ink, bg, worst, amount, high };
}
