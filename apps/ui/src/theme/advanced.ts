// Neither the imported text nor any of its selectors is installed directly.
// The last compound selector must match one of these leaves, even when the
// author uses a selector list, sibling combinators or a universal selector.
const targets = [
  ".win[data-page=task] > .oc-task .oc-scroll .oc-answer > .oc-say",
  ".win[data-page=task] > .oc-task .oc-scroll .oc-answer > .oc-say :is(p,pre,code,strong,em,blockquote,li,th,td,h1,h2,h3,h4,h5,h6)",
  ".win[data-page=task] > .oc-task .oc-scroll .me > div",
  ".win > .oc-side .row[data-task] > .el[title]",
  ".win[data-page=task] > .oc-overview .oc-diff .cl > .oc-code",
  ".win[data-page=task] > .oc-overview .oc-diff .oc-code > span:not(.oc-eof)",
  ".win[data-page=task] > .oc-overview .files-lines .cl > span:last-child",
  ".win:is([data-page=task],[data-page=new]) > main .oc-composer textarea",
];
const rowTarget = ".win > .oc-side .row[data-task]";
const protectedAreas =
  ".ly,.sheet,.hd,.need,.oc-request,.oc-ask,.oc-choices,.oc-detail-actions,.oc-attachments,.oc-link,.settings-main,.oc-secret,[role=dialog],[role=alert],[role=status],[data-protected]";
const avoid = `:not(:is(${protectedAreas}),:is(${protectedAreas}) *)`;
const properties = new Set([
  "color",
  "background-color",
  "font-style",
  "font-weight",
  "font-family",
  "font-variant-ligatures",
  "font-variant-numeric",
  "font-kerning",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "font-size",
  "text-align",
  "text-wrap-style",
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "text-underline-position",
  "text-underline-offset",
  "text-decoration-thickness",
  "overflow-wrap",
  "word-break",
  "hyphens",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  ...["left", "right", "top", "bottom"].flatMap((side) => [
    `border-${side}-color`,
    `border-${side}-width`,
    `border-${side}-style`,
    `padding-${side}`,
    `margin-${side}`,
  ]),
]);
function reject(): never {
  throw new Error("unsafe_style");
}
// Constructed sheets silently discard imports. Reject those tokens even when
// the rest of the input contains otherwise valid declarations. Escaped names,
// custom properties and dynamic functions never reach the output sheet.
function preflight(raw: string) {
  const lower = raw.toLowerCase();
  for (const token of [
    "@",
    "\\",
    "!",
    "\0",
    "url(",
    "src(",
    "image-set(",
    "var(",
    "attr(",
    ":has(",
    ":root",
    "::",
    "&",
  ])
    if (lower.includes(token)) reject();
}
function checkSize(rule: CSSStyleRule, key: string) {
  const typed = rule.styleMap.get(key);
  if (!(typed instanceof CSSUnitValue)) return reject();
  const { unit, value } = typed;
  if (!Number.isFinite(value) || value < 0) return reject();
  if (key === "line-height") {
    if (unit !== "number" || value < 1.2 || value > 2.4) reject();
  } else if (key === "font-size") {
    if (unit === "px" ? value < 11 || value > 24 : unit !== "em" || value < 0.9 || value > 1.2)
      reject();
  } else {
    const cap =
      key.startsWith("border-") && !key.endsWith("radius") ? 4 : key.endsWith("spacing") ? 3 : 24;
    if (unit !== "px" || value > cap) reject();
  }
}
function check(rule: CSSStyleRule, key: string, value: string) {
  if (!properties.has(key) || !value || value.length > 192 || rule.style.getPropertyPriority(key))
    return reject();
  preflight(value);
  if (key === "text-decoration-thickness" && (value === "auto" || value === "initial")) return;
  if (key.startsWith("border-") && key.endsWith("-width") && ["medium", "thin"].includes(value))
    return;
  if (value.includes("(") && !key.endsWith("color")) reject();
  if (key.endsWith("color")) {
    const color = value.toLowerCase();
    if (color.includes("(") && color.slice(0, color.indexOf("(")) !== "rgb") reject();
    if (color === "transparent" || color === "canvas" || color === "canvastext") reject();
  }
  if (
    key.startsWith("margin-") ||
    key.startsWith("padding-") ||
    key.endsWith("width") ||
    key.endsWith("radius") ||
    key.endsWith("spacing") ||
    key === "font-size" ||
    key === "line-height" ||
    key === "text-underline-offset" ||
    key === "text-decoration-thickness"
  )
    checkSize(rule, key);
}
export function advancedSheet(raw: string) {
  if (!raw.trim() || raw.length > 16384) return reject();
  preflight(raw);
  const parsed = new CSSStyleSheet(),
    output = new CSSStyleSheet();
  parsed.replaceSync(raw);
  if (!parsed.cssRules.length || parsed.cssRules.length > 64) reject();
  function addRule(selector: string, boundary: string) {
    // CSSOM setters accept one selector and one property, never a whole block.
    const at = output.insertRule("* {}", output.cssRules.length);
    const target = output.cssRules[at];
    if (!(target instanceof CSSStyleRule)) return reject();
    target.selectorText = `:is(${selector}):is(${boundary})${avoid}`;
    if (target.selectorText === "*") return reject();
    return target.style;
  }
  for (const rule of parsed.cssRules) {
    if (
      !(rule instanceof CSSStyleRule) ||
      rule.cssRules.length ||
      !rule.style.length ||
      rule.style.length > 48 ||
      rule.selectorText.length > 512
    )
      reject();
    preflight(rule.selectorText);
    const block = addRule(rule.selectorText, targets.join(","));
    let row: CSSStyleDeclaration | undefined;
    for (const key of rule.style) {
      const value = rule.style.getPropertyValue(key);
      // The background shorthand expands to several subproperties. Only keep
      // the color. Never allow gradients, paint worklets or a URL as an image.
      if (key.startsWith("background-") && key !== "background-color") {
        if (key === "background-image" && value !== "none") reject();
        continue;
      }
      if (key.startsWith("border-image-")) {
        if (key === "border-image-source" && value !== "none") reject();
        continue;
      }
      check(rule, key, value);
      block.setProperty(key, value);
      if (key.endsWith("radius")) {
        row ??= addRule(rule.selectorText, rowTarget);
        row.setProperty(key, value);
      }
    }
    if (!block.length) reject();
  }
  return output;
}
export function installSheet(target: Document | ShadowRoot, sheet: CSSStyleSheet) {
  target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  return () => {
    target.adoptedStyleSheets = target.adoptedStyleSheets.filter((s) => s !== sheet);
  };
}
