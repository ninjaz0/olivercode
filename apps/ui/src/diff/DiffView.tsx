import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Icon, IconButton, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import {
  type Cell,
  type CommentLine,
  cellId,
  type DiffPage,
  type DiffSource,
  type Row,
  type WindowOptions,
} from "./display.ts";
import { schedule } from "./jobs.ts";
import { text } from "./text.ts";
import type { Job } from "./worker.ts";
import "./diff.css";

export interface DiffViewProps extends DiffSource {
  onComment?: (line: CommentLine) => void;
  comment?: Pick<CommentLine, "side" | "number"> & { editor: ReactNode };
  wrap?: boolean;
  colorblind?: boolean;
}

// Keep at most one live comparison and one pending frame, even when the file
// is changing faster than a worker can finish. A superseded static view is cancelled.
function useComparison(job: Job) {
  const [state, setState] = useState<{ job: Job; data: DiffPage | null }>();
  const cancel = useRef<() => void>(undefined);
  const latest = useRef(job);
  useEffect(
    () => () => {
      cancel.current?.();
      cancel.current = undefined;
    },
    [],
  );
  useEffect(() => {
    latest.current = job;
    function run(next: Job) {
      cancel.current = schedule(next, (data) => {
        cancel.current = undefined;
        setState({ job: next, data });
        if (next !== latest.current) run(latest.current);
      });
    }
    if (job.source.tail !== undefined && cancel.current) return;
    cancel.current?.();
    run(job);
  }, [job]);
  return state?.job === job || job.source.tail !== undefined ? state : undefined;
}

export function Pager({
  index,
  count,
  onChange,
  parts = false,
}: {
  index: number;
  count: number;
  onChange: (index: number) => void;
  parts?: boolean;
}) {
  if (count < 2) return null;
  return (
    <div className="oc-pager n">
      <IconButton
        icon="cl"
        size="sm"
        label={parts ? text.previousPart : text.previousPage}
        disabled={!index}
        onClick={() => onChange(index - 1)}
      />
      <input
        key={index}
        aria-label={parts ? text.part : text.page}
        inputMode="numeric"
        defaultValue={index + 1}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const value = Number(event.currentTarget.value);
          if (Number.isInteger(value) && value >= 1 && value <= count) onChange(value - 1);
          else event.currentTarget.value = String(index + 1);
        }}
      />
      <span>/ {count}</span>
      <IconButton
        icon="cr"
        size="sm"
        label={parts ? text.nextPart : text.nextPage}
        disabled={index >= count - 1}
        onClick={() => onChange(index + 1)}
      />
    </div>
  );
}

function Content({ cell, onPart }: { cell: Cell; onPart: (part: number) => void }) {
  let offset = cell.start;
  const code = cell.tokens.map((t) => {
    const key = offset;
    offset += t.text.length;
    return (
      <span key={key} className={cx(t.style, t.changed && "oc-edit", t.match && "oc-hit")}>
        {t.text}
      </span>
    );
  });
  return (
    <>
      <span className="oc-code">
        {code.length ? code : " "}
        {cell.noNewline && <span className="oc-eof">{text.noNewline}</span>}
      </span>
      {cell.parts > 1 && (
        <div className="oc-parts">
          <Pager parts count={cell.parts} index={cell.part} onChange={onPart} />
          {cell.controls && <span className="am">{text.controls}</span>}
        </div>
      )}
    </>
  );
}

function Viewer({
  path,
  before,
  after,
  layout,
  ignoreWhitespace,
  tail,
  search,
  onComment,
  comment,
  wrap = true,
  colorblind,
}: DiffViewProps) {
  const [view, setView] = useState<WindowOptions>({});
  const root = useRef<HTMLDivElement>(null);
  const job = useMemo(
    () => ({ source: { path, before, after, layout, ignoreWhitespace, tail, search }, view }),
    [path, before, after, layout, ignoreWhitespace, tail, search, view],
  );
  const frame = useComparison(job);
  const result = frame?.data;
  const split = layout === "split";
  const page = result?.page ?? 0;
  const move = useRef(false);
  useEffect(() => {
    if (!result || !move.current) return;
    move.current = false;
    root.current?.scrollIntoView({ block: "start" });
  }, [result]);

  function render(row: Row) {
    if ("gap" in row)
      return (
        <button
          type="button"
          className="gap"
          key={row.id}
          onClick={() =>
            setView({ ...view, anchor: row.id, expanded: [...(view.expanded ?? []), row.id] })
          }
        >
          <Icon name="cd" size="xs" />
          {text.expand(row.gap)}
        </button>
      );
    function line(cell?: Cell, oldNumber?: number) {
      if (!cell) return <div className="cl v" />;
      const add = cell.side === "after";
      return (
        <div className={cx("cl m", !rowSame && (add ? "a" : "d"))}>
          {!split && <span>{add ? oldNumber : cell.number}</span>}
          <span>{split || add ? cell.number : ""}</span>
          <span>{rowSame ? "" : add ? "+" : "−"}</span>
          <Content
            cell={cell}
            onPart={(part) =>
              setView({ ...view, pieces: { ...view.pieces, [cellId(cell)]: part } })
            }
          />
          {onComment && (
            <button
              type="button"
              className="cm-b"
              aria-label={text.comment(cell.side, cell.number)}
              title={text.say}
              onClick={() =>
                onComment({
                  side: cell.side,
                  number: cell.number,
                  text:
                    frame?.job.source[cell.side]?.slice(cell.start, cell.start + cell.length) ?? "",
                })
              }
            >
              <Icon name="plus" size="xs" />
            </button>
          )}
        </div>
      );
    }
    const rowSame = row.same;
    const active =
      comment &&
      (row[comment.side]?.number === comment.number ||
        (comment.side === "before" && row.oldNumber === comment.number));
    return (
      <Fragment key={row.id}>
        {split ? (
          <div className="two">
            <div>{line(row.before)}</div>
            <div>{line(row.after)}</div>
          </div>
        ) : (
          line(row.before ?? row.after, row.oldNumber)
        )}
        {active && comment.editor}
      </Fragment>
    );
  }
  if (result === null)
    return (
      <Empty>
        {text.compareFailed}{" "}
        <Button size="sm" onClick={() => setView({ ...view })}>
          {text.retry}
        </Button>
      </Empty>
    );
  if (!result)
    return (
      <div className="oc-reading" role="status">
        <Spinner />
        {text.comparing}
      </div>
    );
  if (result.tooLarge) return <Empty>{text.tooLarge}</Empty>;
  if (!result.rows.length) return <Empty>{text.empty}</Empty>;
  const pager = (
    <Pager
      index={page}
      count={result.pages}
      onChange={(p) => {
        move.current = true;
        setView({ ...view, anchor: undefined, page: p });
      }}
    />
  );
  const wide = result.rows.some(
    (r) =>
      !("gap" in r) &&
      Math.max(r.before?.number ?? 0, r.after?.number ?? 0, r.oldNumber ?? 0) > 999,
  );
  return (
    <div
      ref={root}
      className={cx("oc-diff", wrap && "oc-wrap", colorblind && "oc-alternate", wide && "oc-wide")}
    >
      {result.coarse && <div className="oc-reading">{text.coarse}</div>}
      {pager}
      {result.rows.map(render)}
      {pager}
    </div>
  );
}

export function DiffView(props: DiffViewProps) {
  return (
    <Viewer
      key={JSON.stringify([
        props.path,
        props.layout,
        props.search,
        props.ignoreWhitespace,
        props.tail,
      ])}
      {...props}
    />
  );
}
