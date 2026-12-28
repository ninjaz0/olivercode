import { syntaxKeys, ThemeExport, ThemeFile, terminalKeys } from "@olivercode/contracts";
import { luminance, mix } from "./palette.ts";

function object(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}
// Skip comments and trailing commas only outside JSON strings. Never resolve
// "include" paths, load a grammar or evaluate an extension.
export function jsonData(raw: string): unknown {
  if (raw.length > 524288) throw new Error("large");
  let out = "",
    quoted = false,
    depth = 0,
    comma = -1;
  const value = raw.replace(/^\uFEFF/, "");
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) {
      out += c;
      if (c === "\\") out += value[++i];
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === "/" && value[i + 1] === "/") {
      while (i + 1 < value.length && !/[\r\n]/.test(value[i + 1] ?? "")) i++;
      out += " ";
      continue;
    }
    if (c === "/" && value[i + 1] === "*") {
      const end = value.indexOf("*/", i + 2);
      if (end < 0) throw new Error("invalid");
      i = end + 1;
      out += " ";
      continue;
    }
    if (c === '"') quoted = true;
    if (c === "{" || c === "[") {
      if (++depth > 32) throw new Error("depth");
    }
    if (c === "}" || c === "]") {
      if (comma >= 0) out = out.slice(0, comma);
      depth--;
    }
    if (c === ",") comma = out.length;
    else if (c && !/\s/.test(c)) comma = -1;
    out += c;
  }
  return JSON.parse(out);
}
function color(raw: unknown, base: string) {
  if (typeof raw !== "string" || !/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(raw)) return;
  const hex = raw.length <= 5 ? `#${[...raw.slice(1)].map((c) => c + c).join("")}` : raw;
  return hex.length === 9
    ? mix(base, hex.slice(0, 7), Number.parseInt(hex.slice(7), 16) / 255)
    : hex;
}
const tokenMap = [
  ["kw", /^(keyword|storage|constant\.language)(\.|$)/],
  ["str", /^string(\.|$)/],
  ["tag", /^entity\.name\.tag(\.|$)/],
  ["attr", /^(entity\.other\.attribute-name|variable\.other\.property|constant\.numeric)(\.|$)/],
  ["com", /^comment(\.|$)/],
  ["fn", /^(entity\.name\.function|support\.function)(\.|$)/],
] as const;
export function importTheme(raw: string) {
  const source = object(jsonData(raw));
  if (!("colors" in source) && !("tokenColors" in source)) {
    const { advancedCss, ...theme } = ThemeExport.parse(source);
    return { theme, advancedCss };
  }
  const colors = object(source.colors);
  const used = new Set<string>();
  const inferred: string[] = [],
    ignored: string[] = [];
  const initial = source.type === "dark" || source.type === "hc" ? "#17181b" : "#ffffff";
  function pick(base: string, ...keys: string[]) {
    for (const key of keys) {
      const value = color(colors[key], base);
      if (value) {
        used.add(key);
        return value;
      }
    }
  }
  const bg = pick(initial, "editor.background", "editorPane.background");
  if (!bg) throw new Error("missing_background");
  const dark =
    source.type === "dark" ||
    source.type === "hc" ||
    (source.type !== "light" && source.type !== "hcLight" && luminance(bg) < 0.18);
  const fallback = (key: string, value: string) => {
    inferred.push(key);
    return value;
  };
  const foreground =
    pick(bg, "editor.foreground", "foreground") ??
    fallback("editor.foreground", dark ? "#f1f2f5" : "#17181c");
  const accent =
    pick(
      bg,
      "button.background",
      "focusBorder",
      "textLink.foreground",
      "activityBarBadge.background",
    ) ?? fallback("button.background", "#0b66dd");
  const sidebar = pick(bg, "sideBar.background") ?? fallback("sideBar.background", bg);
  const syntax: ThemeFile["syntax"] = {};
  if (Array.isArray(source.tokenColors)) {
    for (const item of source.tokenColors) {
      const rule = object(item);
      const scopes = Array.isArray(rule.scope) ? rule.scope : [rule.scope];
      const ink = color(object(rule.settings).foreground, bg);
      for (const scope of scopes) {
        if (typeof scope !== "string") continue;
        for (const one of scope.split(",")) {
          const tag = one.trim();
          const token = tokenMap.find(([, regex]) => regex.test(tag))?.[0];
          if (token && ink) {
            syntax[token] = ink;
            used.add(tag);
          } else ignored.push(tag);
        }
      }
    }
  }
  for (const k of syntaxKeys) if (!syntax[k]) inferred.push(k);
  const terminal: ThemeFile["terminal"] = {};
  const tm = pick(bg, "terminal.background") ?? fallback("terminal.background", bg);
  terminal.background = tm;
  for (const k of terminalKeys) {
    if (k === "background") continue;
    const key =
      k === "foreground"
        ? "terminal.foreground"
        : k === "cursor"
          ? "terminalCursor.foreground"
          : `terminal.ansi${k[0]?.toUpperCase()}${k.slice(1)}`;
    const value = pick(tm, key);
    if (value) terminal[k] = value;
    else inferred.push(key);
  }
  for (const k of Object.keys(colors)) if (!used.has(k)) ignored.push(k);
  for (const k of ["include", "semanticTokenColors", "semanticHighlighting"])
    if (k in source) ignored.push(k);
  const name =
    typeof source.name === "string"
      ? source.name
          .replace(/[\p{Cc}\p{Bidi_Control}<>/\\]/gu, "")
          .trim()
          .slice(0, 48)
      : "";
  const theme = ThemeFile.parse({
    version: 1,
    name: name || "VS Code",
    mode: dark ? "dark" : "light",
    background: bg,
    foreground,
    accent,
    sidebar,
    syntax,
    terminal,
  });
  return { theme, report: { used: [...used], inferred, ignored: [...new Set(ignored)] } };
}
