import { diffArrays, diffChars } from "diff";
import {
  type Cell,
  cellId,
  type DiffPage,
  type DiffSource,
  type Row,
  type Side,
  type WindowOptions,
} from "./display.ts";
import { type Interval, tokens } from "./syntax.ts";

const pageSize = 96;
const pieceSize = 768;
interface Line {
  text: string;
  start: number;
  number: number;
  terminated: boolean;
}
interface Pair {
  left?: Line;
  right?: Line;
  same: boolean;
  only?: Side;
}
function lines(source = "") {
  const result: Line[] = [];
  let start = 0;
  for (const newline of source.matchAll(/\r\n?|\n/g)) {
    // Millions of empty lines can exhaust the worker even in a small snapshot.
    if (result.length >= 300_000) return;
    result.push({
      text: source.slice(start, newline.index),
      start,
      number: result.length + 1,
      terminated: true,
    });
    start = newline.index + newline[0].length;
  }
  if (start < source.length && result.length >= 300_000) return;
  if (start < source.length)
    result.push({ text: source.slice(start), start, number: result.length + 1, terminated: false });
  return result;
}
function pair(input: DiffSource) {
  const left = lines(input.before),
    right = lines(input.after);
  if (!left || !right) return;
  const key = (l: Line) =>
    (input.ignoreWhitespace ? l.text.replace(/[ \t]+/g, "") : l.text) + (l.terminated ? "\n" : "");
  const changes = diffArrays(left.map(key), right.map(key), { maxEditLength: 1600, timeout: 300 });
  const rows: Pair[] = [];
  let i = 0,
    j = 0;
  const changed = (d: number, a: number) => {
    if (input.layout === "split") {
      for (let k = 0; k < Math.max(d, a); k++)
        rows.push({
          same: false,
          left: k < d ? left[i + k] : undefined,
          right: k < a ? right[j + k] : undefined,
        });
    } else {
      for (let k = 0; k < d; k++)
        rows.push({
          same: false,
          left: left[i + k],
          right: k < a ? right[j + k] : undefined,
          only: "before",
        });
      for (let k = 0; k < a; k++)
        rows.push({
          same: false,
          left: k < d ? left[i + k] : undefined,
          right: right[j + k],
          only: "after",
        });
    }
    i += d;
    j += a;
  };
  if (!changes) {
    // Preserve both complete sides even for a pathological edit distance.
    changed(left.length, right.length);
  } else {
    let d = 0,
      a = 0;
    for (const part of changes) {
      if (part.added) a += part.count;
      else if (part.removed) d += part.count;
      else {
        changed(d, a);
        d = a = 0;
        for (let k = 0; k < part.count; k++)
          rows.push({ same: true, left: left[i++], right: right[j++] });
      }
    }
    changed(d, a);
  }
  return { rows, coarse: !changes };
}

function edits(left: string, right: string): Record<Side, Interval[]> {
  const result: Record<Side, Interval[]> = { before: [], after: [] };
  const parts =
    left.length + right.length <= 2 * pieceSize
      ? diffChars(left, right, { maxEditLength: 96 })
      : undefined;
  let i = 0,
    j = 0;
  if (parts) {
    for (const part of parts) {
      const size = part.value.length;
      if (part.removed) result.before.push([i, i + size]);
      if (part.added) result.after.push([j, j + size]);
      if (!part.added) i += size;
      if (!part.removed) j += size;
    }
  } else {
    while (i < left.length && left[i] === right[i]) i++;
    while (j < Math.min(left.length, right.length) - i && left.at(-1 - j) === right.at(-1 - j)) j++;
    result.before.push([i, left.length - j]);
    result.after.push([i, right.length - j]);
  }
  return result;
}

function boundary(text: string, index: number) {
  return index > 0 && /[\uDC00-\uDFFF]/.test(text[index] ?? "") ? index - 1 : index;
}

function render(
  row: Pair,
  id: number,
  input: DiffSource,
  view: WindowOptions,
  search: string,
): Row {
  const { left, right, same, only } = row;
  const ranges = !same && left && right ? edits(left.text, right.text) : undefined;
  function cell(side: Side, line: Line | undefined): Cell | undefined {
    if (!line || (only && only !== side)) return;
    const { start, number, text } = line;
    const intervals = ranges?.[side] ?? [];
    const hit = search ? text.toLowerCase().indexOf(search) : -1;
    const focus = hit >= 0 ? hit : (intervals[0]?.[0] ?? 0);
    const parts = Math.max(1, Math.ceil(text.length / pieceSize));
    const part = Math.min(
      parts - 1,
      view.pieces?.[cellId({ side, number })] ?? Math.floor(focus / pieceSize),
    );
    const lo = boundary(text, part * pieceSize);
    const hi = boundary(text, Math.min(text.length, (part + 1) * pieceSize));
    const local: Interval[] = intervals
      .filter(([a, b]) => a < hi && b > lo)
      .map(([a, b]) => [Math.max(a - lo, 0), Math.min(b, hi) - lo]);
    return {
      start,
      number,
      side,
      length: text.length,
      part,
      parts,
      controls: parts > 1 && /\p{Bidi_Control}/u.test(text),
      noNewline: !line.terminated && !!left && !!right && left.terminated !== right.terminated,
      tokens: tokens(input.path, text.slice(lo, hi), local, search),
    };
  }
  const unified = same && input.layout === "unified";
  return {
    id,
    same,
    before: unified ? undefined : cell("before", left),
    after: cell("after", right),
    oldNumber: unified ? left?.number : undefined,
  };
}

export function compare(input: DiffSource, view: WindowOptions = {}): DiffPage {
  const diff = pair(input);
  if (!diff) return { rows: [], page: 0, pages: 0, matches: 0, coarse: false, tooLarge: true };
  const { rows, coarse } = diff;
  const search = input.search?.trim().toLowerCase() ?? "";
  const open = new Set(view.expanded);
  const visible: (number | { id: number; gap: number })[] = [];
  let matches = 0;
  if (input.tail !== undefined) {
    for (let i = Math.max(0, rows.length - Math.floor(input.tail)); i < rows.length; i++)
      visible.push(i);
  } else {
    const shown = new Uint8Array(rows.length);
    for (const [i, row] of rows.entries()) {
      if (search) {
        if (
          !(row.only !== "after" && row.left?.text.toLowerCase().includes(search)) &&
          !(row.only !== "before" && row.right?.text.toLowerCase().includes(search))
        )
          continue;
        matches++;
      } else if (row.same) continue;
      shown.fill(1, Math.max(0, i - 3), i + 4);
    }
    for (let i = 0; i < rows.length; ) {
      if (shown[i]) {
        visible.push(i++);
        continue;
      }
      const id = i;
      while (i < rows.length && !shown[i]) i++;
      if (open.has(id)) {
        for (let j = id; j < i; j++) visible.push(j);
      } else visible.push({ id, gap: i - id });
    }
  }
  const pages = Math.ceil(visible.length / pageSize);
  const focus = view.anchor === undefined ? -1 : visible.indexOf(view.anchor);
  const page = Math.max(
    0,
    Math.min(
      pages - 1,
      focus >= 0
        ? Math.floor(focus / pageSize)
        : (view.page ?? (input.tail === undefined ? 0 : pages - 1)),
    ),
  );
  const result: Row[] = [];
  for (const item of visible.slice(page * pageSize, (page + 1) * pageSize)) {
    if (typeof item !== "number") result.push(item);
    else {
      const row = rows[item];
      if (row) result.push(render(row, item, input, view, search));
    }
  }
  return { rows: result, page, pages, coarse, matches };
}
