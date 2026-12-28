import { palette, preset } from "@olivercode/appearance";
import { Visual } from "@olivercode/contracts";
import { flowRows, linePoints, slices, swatch } from "./drawing.ts";

const escapeText = (s: string) =>
  s
    .toWellFormed()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'none'";

function line(v: Extract<Visual, { kind: "line" }>) {
  const { points, low, high } = linePoints(v);
  const coords = points.map(({ x, y }) => [80 + x * 530, 32 + y * 180] as const);
  const labels = points
    .map(({ label, value }, i) => {
      const [x, y] = coords[i] ?? [0, 0];
      const visible = points.length <= 8 || i === 0 || i === points.length - 1;
      return `<circle cx="${x}" cy="${y}" r="${visible ? 4 : 2}"><title>${escapeText(label)} · ${value}</title></circle>${visible ? `<text x="${x}" y="244" text-anchor="middle">${escapeText(Array.from(label).slice(0, 5).join(""))}</text>` : ""}`;
    })
    .join("");
  return `<svg role="img" aria-label="${escapeText(v.alt)}" viewBox="0 0 660 260">
  ${[32, 77, 122, 167, 212].map((y) => `<path d="M80 ${y}H610" stroke="var(--line)"/>`).join("")}
  <text x="72" y="36" text-anchor="end">${Number(high.toPrecision(5))}</text>
  <text x="72" y="216" text-anchor="end">${Number(low.toPrecision(5))}</text>
  <polyline fill="none" stroke="var(--s0)" stroke-width="3" stroke-linejoin="round" points="${coords.map((c) => c.join(",")).join(" ")}"/>${labels}</svg>
  <details><summary>查看全部 ${points.length} 个数据点</summary><dl>${points.map((p) => `<dt>${escapeText(p.label)}</dt><dd>${p.value}</dd>`).join("")}</dl></details>`;
}
function body(v: Visual) {
  if (v.kind === "line") return line(v);
  if (v.kind === "pie") {
    const parts = slices(v);
    const stops = parts
      .map(({ start, end }, i) => `var(--${swatch(i)}) ${start * 100}% ${end * 100}%`)
      .join(",");
    return `<section class="pie"><div class="disc" style="background:conic-gradient(${stops})"></div><div>${parts
      .map(
        ({ label, value, share }, i) =>
          `<div class="key"><i style="background:var(--${swatch(i)})"></i>${escapeText(label)}<b>${value}</b><span>${share}</span></div>`,
      )
      .join("")}</div></section>`;
  }
  if (v.kind === "flow") {
    const rows = flowRows(v);
    return `<div class="flow">${rows
      .map(
        ({ number, label, targets }) =>
          `<div class="step"><b>${number}</b>${escapeText(label)}</div>${targets
            .map(
              ({ to, label }) =>
                `<div class="target">${to > number ? "↓" : "↑"} ${label ? escapeText(label) : ""}${v.links ? `　${to} · ${escapeText(v.steps[to - 1] ?? "")}` : ""}</div>`,
            )
            .join("")}`,
      )
      .join("")}</div>`;
  }
  if (v.kind === "page") {
    // Only enum tag/class names come from the validated document. Always escape text,
    // including things that look like previously escaped markup.
    return `<article class="report">${v.tokens
      .map((token) =>
        typeof token === "string"
          ? escapeText(token)
          : "end" in token
            ? `</${token.end}>`
            : `<${token.tag}${token.className ? ` class="${token.className}"` : ""}>`,
      )
      .join("")}</article>`;
  }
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
        `<details class="bar"><summary><strong>${escapeText(label)}</strong><span><i style="width:${max ? (100 * value) / max : 0}%"></i></span><b>${value}</b></summary><p>${total ? `占总量的 ${((100 * value) / total).toFixed(1)}%` : "总量为 0"}</p></details>`,
    )
    .join("");
}

export function visualColors(dark: boolean, override = false) {
  const mode = dark ? "dark" : "light";
  const { vars } = palette(preset("default", mode), {}, "default");
  const values = Object.entries(vars)
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  return `${override ? ":root " : ""}body{${values};color:var(--ink);background:var(--bg);color-scheme:${mode}}`;
}
export function visualPage(value: Visual, dark: boolean) {
  const v = Visual.parse(value);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>${escapeText(v.title)}</title>
<style>
${visualColors(dark)}
body{font:15px/1.6 system-ui;padding:16px 22px;max-width:860px;margin:auto;overflow-wrap:anywhere}
body>h1{font-size:21px;margin:8px 0} body>p{margin:4px 0 18px;color:var(--ink2)}
details{margin:4px 0;border-radius:12px;padding:10px}
details[open],details:hover{background:var(--bg2)} summary{cursor:pointer}
.bar summary{display:grid;align-items:center;gap:12px;grid-template-columns:24% 1fr auto}
.bar span{height:15px} i{display:block;height:100%;border-radius:5px;background:var(--s0)}
.bar p{margin:4px 0 0 calc(24% + 12px)} b{font-variant-numeric:tabular-nums}
dl{display:grid;grid-template-columns:55% 1fr;gap:6px;margin:10px}dd{margin:0}
svg{width:100%;fill:var(--s0)}text{font-size:13px;fill:var(--ink2)}
.pie{display:grid;grid-template-columns:40% 1fr;align-items:center;gap:5%;padding:10px}
.disc{aspect-ratio:1;border-radius:50%}.key{display:grid;grid-template-columns:12px 1fr auto 60px;gap:12px;align-items:center;padding:8px 0}
.key i{height:12px}.key span{text-align:right;color:var(--ink2)}
.flow{max-width:500px;margin:auto}.step{display:flex;align-items:center;gap:12px;padding:10px 16px;border:1px solid var(--line);border-radius:12px;background:var(--bg2);margin-top:5px}
.step b{color:var(--blueink);min-width:24px}.target{padding:3px 22px;color:var(--ink2)}
.report h1,.report h2,.report h3,.report h4,.report p{margin:6px 0 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:12px;margin:12px 0}
.card{background:var(--bg2);border:1px solid var(--line2);border-radius:14px;padding:14px 18px}
.accent{color:var(--blueink)}.muted,small{color:var(--ink3)}mark{background:var(--amberbg);color:var(--amberink)}
table{border-collapse:collapse;width:100%;table-layout:fixed}td,th{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left}
pre{white-space:pre-wrap}hr{border:0;border-top:1px solid var(--line)}
@media(max-width:520px){.pie{display:block}.disc{width:65%;margin:auto}}
</style></head><body><h1>${escapeText(v.title)}</h1><p>${escapeText(v.alt)}</p>${body(v)}</body></html>`;
}
