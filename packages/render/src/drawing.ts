import type { Visual } from "@olivercode/contracts";

type Kind<K extends Visual["kind"]> = Extract<Visual, { kind: K }>;

// Shared by the exported picture, the in-chat preview and the isolated page.
export function linePoints({ items }: Kind<"line">) {
  const values = items.map(({ value }) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const points = items.map(({ label, value }, i) => ({
    label,
    value,
    x: i / (items.length - 1),
    y: low === high ? 0.5 : (high - value) / (high - low),
  }));
  return { points, low, high };
}

export function slices({ items }: Kind<"pie">) {
  const total = items.reduce((n, x) => n + x.value, 0);
  let amount = 0;
  return items.map(({ value, label }) => {
    const start = amount / total;
    amount += value;
    return {
      value,
      label,
      start,
      end: amount / total,
      share: `${((value / total) * 100).toFixed(1)}%`,
    };
  });
}

export function flowRows({ steps, links }: Kind<"flow">) {
  const edges =
    links ?? steps.slice(1).map((_, i) => ({ from: i + 1, to: i + 2, label: undefined }));
  return steps.map((label, i) => ({
    number: i + 1,
    label,
    targets: edges.filter((edge) => edge.from === i + 1),
  }));
}

export function pageLines({ tokens }: Kind<"page">) {
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (line.trim()) lines.push(line.trim());
    line = "";
  };
  for (const token of tokens) {
    if (typeof token === "string") line += token.replace(/\s+/g, " ");
    else {
      const tag = "tag" in token ? token.tag : token.end;
      if (!["span", "strong", "em", "code", "small", "mark"].includes(tag)) flush();
    }
  }
  flush();
  return lines;
}

export function descriptions(v: Visual) {
  if (v.kind === "page") return pageLines(v);
  if (v.kind === "flow")
    return flowRows(v).map(({ number, label, targets }) =>
      [`${number}. ${label}`, ...targets.map((t) => `${t.label ?? ""} → ${t.to}`.trim())].join(
        "\t",
      ),
    );
  if (v.kind === "table") return v.rows.map((row) => row.join("\t"));
  return v.items.map(({ label, value }) => `${label}\t${value}`);
}

const series = ["s0", "s2", "amber", "purple", "s1", "ink3"] as const;
export const swatch = (index: number) => series[index % series.length] ?? "s0";
