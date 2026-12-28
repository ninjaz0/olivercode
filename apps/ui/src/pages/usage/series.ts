import type { Query, UsageAmount, UsageReport } from "@olivercode/contracts";
import { text } from "./text.ts";

export const ranges = [1, 7, 14, 30, 90] as const;
export type Range = (typeof ranges)[number];
export type UsageQuery = Extract<Query, { type: "usage" }>;
export const hour = 3600000;
export function queryFor(range: Range, now = new Date()): UsageQuery {
  if (range === 1) {
    const to =
      +now - now.getMinutes() * 60000 - now.getSeconds() * 1000 - now.getMilliseconds() + hour;
    return { type: "usage", bucket: "hour", from: to - 24 * hour, to };
  }
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const from = new Date(end);
  from.setDate(from.getDate() - range);
  return { type: "usage", bucket: "day", from: +from, to: +end };
}

export function times({ from, to, bucket }: UsageQuery) {
  const result: number[] = [];
  for (let at = from; at < to; ) {
    result.push(at);
    if (bucket === "hour") at += hour;
    else {
      const next = new Date(at);
      next.setDate(next.getDate() + 1);
      at = next.setHours(0, 0, 0, 0);
    }
  }
  return result;
}

export const tokensOf = (amount: UsageAmount) => amount.totalTokens ?? amount.input + amount.output;
export const metric = (amount: UsageAmount, tokens: boolean, rate: number) =>
  tokens ? tokensOf(amount) : amount.cost === undefined ? undefined : amount.cost * rate;
export function percent(n: number, base: number) {
  if (!base) return "—";
  const value = (n * 100) / base;
  return value > 0 && value < 1
    ? "<1%"
    : value < 100 && value > 99
      ? ">99%"
      : `${Math.round(value)}%`;
}
export function cacheHit(amount: UsageAmount) {
  return amount.incomplete ? text.notKnown : percent(amount.cached, amount.input);
}

const decimals = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});
const integers = new Intl.NumberFormat("zh-CN");
export function format(n: number | undefined, tokens: boolean, exact = false) {
  if (n === undefined) return tokens ? text.notKnown : text.noCost;
  if (!tokens) {
    if (n > 0 && n < 0.01) return text.less;
    return `¥${(n > 0 && n < 1) || exact ? n.toFixed(2) : decimals.format(n)}`;
  }
  if (exact) return text.token(integers.format(n));
  if (n > 0 && n < 1) return "<1";
  const level = n >= 1e8 ? 3 : n >= 1e6 ? 2 : n >= 1e4 ? 1 : 0;
  return level === 0
    ? integers.format(Math.round(n))
    : `${decimals.format(n / (level === 3 ? 1e8 : level === 2 ? 1e6 : 1e4))} ${text.units[level]}`;
}

export function scale(max: number, tokens: boolean) {
  if (!max) return { top: 1, ticks: [0] };
  const size = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.max(
    tokens ? 1 : 0,
    ([1, 2, 2.5, 5, 10].find(
      (n) => n * size >= max / 4 && (!tokens || Number.isInteger(n * size)),
    ) ?? 10) * size,
  );
  const count = Math.ceil(max / step);
  return {
    top: count * step,
    ticks: Array.from({ length: count + 1 }, (_, i) => Number((step * i).toPrecision(4))),
  };
}

export function axisValue(tick: number, tokens: boolean) {
  if (tokens || tick >= 1e4) return format(tick, true);
  return String(tick);
}

function hourLabel(start: Date) {
  // When the clocks go back, the two local hours have different UTC offsets.
  const repeated = [-hour, hour].some(
    (delta) => new Date(+start + delta).getHours() === start.getHours(),
  );
  const zone = repeated
    ? new Intl.DateTimeFormat("en", { timeZoneName: "shortOffset" })
        .formatToParts(start)
        .find((part) => part.type === "timeZoneName")?.value
    : undefined;
  return [text.day(start), text.hour(start.getHours()), zone].filter(Boolean).join(" ");
}

export function color(agentId: string) {
  return agentId === "codex" ? 0 : agentId === "claude" || agentId === "claude-code" ? 1 : 2;
}

export function chartData(report: UsageReport, query: UsageQuery, range: Range, tokens: boolean) {
  const buckets = new Map(report.buckets.map((b) => [b.at, b]));
  const points = times(query);
  const rows = [];
  // Ninety days make twelve full weeks and a first group of six days.
  for (let i = 0; i < points.length; ) {
    const group = points.slice(i, i + (range === 90 ? (i === 0 ? 6 : 7) : 1));
    i += group.length;
    const at = group[0] as number;
    const start = new Date(at);
    const label =
      range === 1
        ? hourLabel(start)
        : range === 90
          ? text.span(text.day(start), text.day(new Date(group.at(-1) as number)))
          : text.day(start);
    const axis =
      range === 1
        ? String(start.getHours())
        : range === 90
          ? `${start.getMonth() + 1}/${start.getDate()}`
          : String(start.getDate());
    const values = new Map<string, number | undefined>();
    let unknown = 0;
    for (const stamp of group) {
      const b = buckets.get(stamp);
      unknown += b?.unknownTurns ?? 0;
      for (const { agentId, amount } of b?.agents ?? []) {
        const v = metric(amount, tokens, report.prices.cnyPerUsd);
        if (v !== undefined) values.set(agentId, (values.get(agentId) ?? 0) + v);
        else if (!values.has(agentId)) values.set(agentId, undefined);
      }
    }
    const segments = [0, 0, 0];
    for (const [id, v] of values) {
      const c = color(id);
      segments[c] = (segments[c] ?? 0) + (v ?? 0);
    }
    rows.push({
      at,
      label,
      axis,
      segments,
      values,
      unknown,
      total: segments.reduce((a, b) => a + b, 0),
    });
  }
  return rows;
}
