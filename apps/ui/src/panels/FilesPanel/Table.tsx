import { useEffect, useRef, useState } from "react";
import { Button, Empty, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Session } from "../../render/session.ts";
import {
  type Cells,
  cell,
  column,
  delimited,
  label,
  type Point,
  type Query,
  type Result,
  rangeOf,
  type Summary,
} from "./grid.ts";
import { errorText, Loading } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

type Connection = Session<Query, Result>;
type Ready = { session: Connection; summary: Summary };
export default function Table({ file, path, cite }: Source) {
  const [delimiter, split] = useState<string>();
  const [ready, set] = useState<Ready>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  useEffect(() => {
    const session = new Session<Query, Result>(
      new Worker(new URL("./table.worker.ts", import.meta.url), { type: "module" }),
    );
    let live = true;
    void session.request({ kind: "open", file, path, delimiter }, 20000).then(
      (result) => {
        if (live && "columns" in result) set({ session, summary: result });
      },
      (e) => {
        if (live) fail(errorText(e));
      },
    );
    return () => {
      live = false;
      session.stop();
    };
  }, [file, path, delimiter]);
  if (!ready) return error ? <Empty>{error}</Empty> : <Loading />;
  const { session, summary } = ready;
  async function change(index: number) {
    wait(true);
    fail("");
    try {
      const value = await session.request({ kind: "sheet", index }, 20000);
      if ("columns" in value) set({ session, summary: value });
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="fv-bar">
        {summary.delimiter ? (
          <>
            <select
              aria-label={t.separator}
              value={summary.delimiter}
              onChange={(e) => {
                set(undefined);
                split(e.target.value);
              }}
            >
              {Object.entries(t.delimiterNames).map(([value, name]) => (
                <option key={name} value={value}>
                  {name}
                </option>
              ))}
            </select>
            <span className="k2">{summary.encoding?.toUpperCase()}</span>
          </>
        ) : (
          <select
            aria-label={t.sheet}
            value={summary.sheet}
            disabled={busy}
            onChange={(e) => void change(Number(e.target.value))}
          >
            {summary.sheets.map(({ name, hidden }, i) => (
              <option key={name} value={i}>
                {name}
                {hidden ? t.hidden : ""}
              </option>
            ))}
          </select>
        )}
        {busy ? (
          <Spinner />
        ) : (
          <span className="k2 n">{t.count(summary.rows, summary.columns)}</span>
        )}
        {summary.note && <span className="k2">{summary.note}</span>}
      </div>
      {busy ? (
        <Loading />
      ) : error ? (
        <Empty>{error}</Empty>
      ) : !summary.rows || !summary.columns ? (
        <Empty>{t.emptyFile}</Empty>
      ) : (
        <Grid key={summary.sheet} {...{ session, summary, cite }} />
      )}
    </>
  );
}

const width = 166,
  height = 30,
  left = 64;
const zero = { r: 0, c: 0 };
function Grid({ session, summary, cite }: Ready & Pick<Source, "cite">) {
  const box = useRef<HTMLTableElement>(null);
  const [cells, show] = useState<Cells>();
  const [pos, scroll] = useState(zero);
  const [anchor, start] = useState(zero);
  const [last, end] = useState(zero);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const toast = useToast();
  const { rows, columns, sheets, sheet } = summary;
  const range = rangeOf(anchor, last);
  const ref =
    label(range.start) + (label(range.start) === label(range.end) ? "" : `:${label(range.end)}`);
  const place = [sheets[sheet]?.name, ref].filter(Boolean).join(" · ");
  useEffect(() => {
    let live = true;
    const frame = requestAnimationFrame(() => {
      const range = {
        start: pos,
        end: { r: Math.min(rows - 1, pos.r + 90), c: Math.min(columns - 1, pos.c + 20) },
      };
      void session.request({ kind: "cells", range }).then(
        (result) => {
          if (live && "range" in result) show(result);
        },
        (e) => {
          if (live) fail(errorText(e));
        },
      );
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [pos, rows, columns, session]);
  async function take(copy: boolean) {
    if (busy) return;
    wait(true);
    try {
      const result = await session.request({ kind: "cells", range, copy: true });
      if (!("range" in result)) return;
      const value = delimited(result.rows, copy);
      if (copy) {
        await navigator.clipboard.writeText(value);
        toast(t.copiedCells);
      } else if (value.length > 16000) toast(t.tooMuch);
      else cite(place, value);
    } catch {
      toast(t.tooMuch);
    } finally {
      wait(false);
    }
  }
  function move(p: Point, extend: boolean) {
    if (!extend) start(p);
    end(p);
    const el = box.current;
    if (!el) return;
    const x = p.c * width,
      y = p.r * height;
    if (y < el.scrollTop || y + 2 * height > el.scrollTop + el.clientHeight) el.scrollTop = y;
    if (x < el.scrollLeft || x + width + left > el.scrollLeft + el.clientWidth) el.scrollLeft = x;
    el.focus({ preventScroll: true });
  }
  if (error) return <Empty>{error}</Empty>;
  const base = cells?.range.start ?? zero;
  const covered = new Set<number>();
  const span = new Map<number, { w: number; h: number }>();
  for (const { start: a, end: b } of cells?.merges ?? []) {
    span.set(a.r * 1024 + a.c, { w: b.c - a.c + 1, h: b.r - a.r + 1 });
    for (let r = Math.max(a.r, base.r); r <= Math.min(b.r, base.r + 90); r++)
      for (let c = Math.max(a.c, base.c); c <= Math.min(b.c, base.c + 20); c++)
        if (r !== a.r || c !== a.c) covered.add(r * 1024 + c);
  }
  return (
    <>
      <div className="fv-bar">
        <input
          key={ref}
          className="fv-address"
          defaultValue={ref}
          aria-label={t.range}
          maxLength={22}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            try {
              const [a, b, extra] = e.currentTarget.value.trim().split(":");
              if (extra !== undefined) throw new Error();
              const first = cell(a ?? ""),
                second = cell(b ?? a ?? "");
              if ([first, second].some((p) => p.c >= columns || p.r >= rows)) throw new Error();
              start(first);
              move(second, true);
            } catch {
              toast(t.badRange);
            }
          }}
        />
        <Button size="sm" disabled={busy} onClick={() => void take(true)}>
          {t.copyCells}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void take(false)}>
          {t.quoteCells}
        </Button>
        <span className="el k2">{cells?.rows[last.r - base.r]?.[last.c - base.c]}</span>
      </div>
      <table
        ref={box}
        tabIndex={-1}
        aria-label={t.grid}
        aria-rowcount={rows}
        aria-colcount={columns}
        className="pb fv-grid"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
            e.preventDefault();
            void take(true);
            return;
          }
          const next = { ...last };
          switch (e.key) {
            case "ArrowDown":
              next.r++;
              break;
            case "ArrowUp":
              next.r--;
              break;
            case "ArrowLeft":
              next.c--;
              break;
            case "ArrowRight":
              next.c++;
              break;
            case "Home":
              next.c = 0;
              if (e.ctrlKey || e.metaKey) next.r = 0;
              break;
            case "End":
              next.c = columns - 1;
              if (e.ctrlKey || e.metaKey) next.r = rows - 1;
              break;
            default:
              return;
          }
          e.preventDefault();
          if (next.r >= 0 && next.r < rows && next.c >= 0 && next.c < columns)
            move(next, e.shiftKey);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const r = Math.max(0, Math.floor(el.scrollTop / height / 12) * 12 - 12);
          const c = Math.max(0, Math.floor(el.scrollLeft / width / 3) * 3 - 3);
          if (r !== pos.r || c !== pos.c) scroll({ r, c });
        }}
      >
        <tbody
          style={{
            display: "block",
            position: "relative",
            height: (rows + 1) * height,
            width: left + columns * width,
          }}
        >
          <tr className="fv-columns">
            {cells?.rows[0]?.map((_, j) => (
              <th
                key={column(base.c + j)}
                scope="col"
                style={{ left: left + (base.c + j) * width, width }}
              >
                {column(base.c + j)}
              </th>
            ))}
          </tr>
          {cells?.rows.map((data, i) => {
            const r = base.r + i;
            return (
              <tr
                key={r}
                aria-rowindex={r + 1}
                className="fv-row"
                style={{ top: (r + 1) * height }}
              >
                <th scope="row">{r + 1}</th>
                {data.map((value, j) => {
                  const c = base.c + j,
                    key = r * 1024 + c;
                  if (covered.has(key)) return null;
                  const size = span.get(key);
                  const selected =
                    r >= range.start.r &&
                    r <= range.end.r &&
                    c >= range.start.c &&
                    c <= range.end.c;
                  return (
                    <td
                      aria-colindex={c + 1}
                      tabIndex={-1}
                      data-selected={selected}
                      aria-current={r === last.r && c === last.c}
                      key={key}
                      title={value}
                      style={{
                        left: left + c * width,
                        width: (size?.w ?? 1) * width,
                        height: (size?.h ?? 1) * height,
                      }}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        if (!e.shiftKey) start({ r, c });
                        end({ r, c });
                        box.current?.focus();
                      }}
                      onPointerEnter={(e) => {
                        if (e.buttons === 1) end({ r, c });
                      }}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
