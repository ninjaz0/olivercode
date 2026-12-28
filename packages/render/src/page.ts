import { Visual } from "@olivercode/contracts";

const escapeText = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'none'";

function body(v: Visual) {
  if (v.kind === "table")
    return v.rows
      .map(
        (r, i) =>
          `<details ${i === 0 ? "open" : ""}><summary>${i + 1} · ${escapeText(r[0] ?? "")}</summary><dl>${r.map((cell, j) => `<dt>${escapeText(v.rows[0]?.[j] ?? "")}</dt><dd>${escapeText(cell)}</dd>`).join("")}</dl></details>`,
      )
      .join("");
  const total = v.items.reduce((n, x) => n + x.value, 0);
  const max = Math.max(...v.items.map((x) => x.value));
  return v.items
    .map(
      ({ label, value }) =>
        `<details><summary><strong>${escapeText(label)}</strong><span><i style="width:${max ? (100 * value) / max : 0}%"></i></span><b>${value}</b></summary><p>${total ? `占总量的 ${((100 * value) / total).toFixed(1)}%` : "总量为 0"}</p></details>`,
    )
    .join("");
}
export function visualColors(dark: boolean, override = false) {
  const selector = override ? ":root " : "";
  return `${selector}body{color:${dark ? "#f5f6f8" : "#17181c"};background:${dark ? "#1e2026" : "#fff"};color-scheme:${dark ? "dark" : "light"}} ${selector}i{background:${dark ? "#5da0ee" : "#2a78d6"}}`;
}
export function visualPage(value: Visual, dark: boolean) {
  const v = Visual.parse(value);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>${escapeText(v.title)}</title>
<style>
${visualColors(dark)}
body{font:15px/1.6 system-ui;padding:16px;max-width:860px;margin:auto;overflow-wrap:anywhere}
h1{font-size:21px;margin:8px 10px} p{margin:8px 10px 20px;opacity:.78}
details{margin:4px 0;border-radius:12px;padding:10px}
details[open],details:hover{background:#3987e51a} summary{cursor:pointer}
summary:has(span){display:grid;align-items:center;gap:12px;grid-template-columns:24% 1fr auto}
span{height:15px} i{display:block;height:100%;border-radius:5px}
details p{margin:4px 0 0 calc(24% + 12px)}b{font-variant-numeric:tabular-nums}
dl{display:grid;grid-template-columns:35% 1fr;margin:10px}dd{margin:0}
</style></head><body><h1>${escapeText(v.title)}</h1><p>${escapeText(v.alt)}</p>${body(v)}</body></html>`;
}
