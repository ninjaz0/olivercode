import { limit } from "./archive.ts";

export type Point = { r: number; c: number };
export type Range = { start: Point; end: Point };
export type Sheet = { name: string; hidden?: boolean };
export type Summary = {
  sheets: Sheet[];
  sheet: number;
  rows: number;
  columns: number;
  delimiter?: string;
  encoding?: string;
  note?: string;
};
export type Grid = { summary: Summary; merges: Range[]; row: (index: number) => string[] };
export type Query =
  | { kind: "open"; file: Blob; path: string; delimiter?: string }
  | { kind: "sheet"; index: number }
  | { kind: "cells"; range: Range; copy?: boolean };
export type Cells = { range: Range; rows: string[][]; merges: Range[] };
export type Result = Summary | Cells;
export function cell(value: string): Point {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(value);
  if (!match?.[1]) throw new Error("invalid");
  const r = Number(match[2]) - 1;
  const c =
    Array.from(match[1].toUpperCase()).reduce((n, s) => 26 * n + s.charCodeAt(0) - 64, 0) - 1;
  limit(r < 500000 && c < 1024);
  return { r, c };
}
export function column(n: number): string {
  return (n >= 26 ? column(Math.floor(n / 26) - 1) : "") + String.fromCharCode(65 + (n % 26));
}
export const label = ({ r, c }: Point) => column(c) + (r + 1);
export function rangeOf(a: Point, b: Point): Range {
  return {
    start: { r: Math.min(a.r, b.r), c: Math.min(a.c, b.c) },
    end: { r: Math.max(a.r, b.r), c: Math.max(a.c, b.c) },
  };
}
export function page(grid: Grid, range: Range, copy = false): Cells {
  const { start, end } = range;
  limit((end.c - start.c + 1) * (end.r - start.r + 1) <= 10000);
  const rows: string[][] = [];
  let length = 0;
  for (let i = start.r; i <= end.r; i++) {
    const row = grid.row(i);
    const selected: string[] = [];
    for (let j = start.c; j <= end.c; j++) {
      const source = row[j] ?? "";
      const value = copy || source.length <= 512 ? source : `${source.slice(0, 512)}…`;
      length += value.length;
      limit(length <= (copy ? 100000 : 1048576));
      selected.push(value);
    }
    rows.push(selected);
  }
  const merges = grid.merges.filter(
    (m) => m.start.r <= end.r && m.start.c <= end.c && m.end.r >= start.r && m.end.c >= start.c,
  );
  // Overlapping merge definitions must not multiply the UI thread's work per viewport.
  let covered = 0;
  for (const m of merges) {
    covered +=
      (Math.min(m.end.r, end.r) - Math.max(m.start.r, start.r) + 1) *
      (Math.min(m.end.c, end.c) - Math.max(m.start.c, start.c) + 1);
    limit(covered <= 10000);
  }
  return { range, rows, merges };
}
export function delimited(rows: string[][], safe: boolean) {
  return rows
    .map((row) =>
      row
        .map((s) => {
          const value = safe && /^\s*[=+@-]/.test(s) ? `'${s}` : s;
          return /[\n\r\t"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
        })
        .join("\t"),
    )
    .join("\n");
}
