import type { FileContent } from "@olivercode/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import type { FilePosition } from "../../app/route.ts";
import { Empty } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { Excerpt } from "./Excerpt.tsx";
import { lineIndex, revealColumn } from "./location.ts";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

function highlight(line: string, path: string) {
  if (!line || line.length > 4096) return line || " ";
  const html = /\.html?$/i.test(path);
  const css = /\.css$/i.test(path);
  if (!html && !css && !/\.[cm]?[jt]sx?$|\.json$/i.test(path)) return line;
  const tokens = html
    ? /<!--.*?-->|<\/?[a-z][\w-]*|\/?>|[\w-]+(?==)|"[^"]*"/gi
    : css
      ? /@[\w-]+|[\w-]+(?=:)|#[0-9a-f]{3,6}\b|\b\d+(?:px|%|fr)?|[.#][a-z][\w-]*/gi
      : /\/\/.*|"[^"]*"|'[^']*'|\b(?:const|let|for|of|await|async|return|if|new|else|function|null|true|false|import|export)\b|\b[\w$]+(?=\()/g;
  const result: ReactNode[] = [];
  let i = 0;
  for (const m of line.matchAll(tokens)) {
    const value = m[0];
    const kind = html
      ? /^<|>$/.test(value)
        ? "tg"
        : value.startsWith('"')
          ? "str"
          : "at"
      : css
        ? value.startsWith("@")
          ? "kw"
          : /^[.#]/.test(value)
            ? "tg"
            : /^\d/.test(value)
              ? "str"
              : "at"
        : value.startsWith("//")
          ? "com"
          : /^["']/.test(value)
            ? "str"
            : line[m.index + value.length] === "("
              ? "fn"
              : "kw";
    result.push(
      line.slice(i, m.index),
      <span key={m.index} className={kind}>
        {value}
      </span>,
    );
    i = m.index + value.length;
  }
  result.push(line.slice(i));
  return result;
}

function Lines({
  path,
  position,
  text,
  added,
  font,
  wrap,
  cite,
}: {
  path: string;
  position?: FilePosition;
  text: string;
  added: boolean;
  font: string;
  wrap: boolean;
  cite: Source["cite"];
}) {
  const box = useRef<HTMLElement>(null);
  const rows = useMemo(() => text.split(/\r\n?|\n/), [text]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    estimateSize: () => 20,
    overscan: 12,
  });
  const target = position ? lineIndex(rows.length, position) : undefined;
  const shown = useRef<FilePosition | undefined>(undefined);
  const items = virtual.getVirtualItems();
  useLayoutEffect(() => {
    if (target !== undefined && shown.current !== position)
      virtual.scrollToIndex(target, { align: "center" });
  }, [position, target, virtual]);
  useLayoutEffect(() => {
    if (!position || shown.current === position || !box.current || target === undefined) return;
    if (
      items.some((item) => item.index === target) &&
      revealColumn(box.current, target, position.column)
    )
      shown.current = position;
  }, [items, target, position]);
  return (
    <>
      <Excerpt lines root={box} place="" cite={cite} />
      <section ref={box} className={cx("pb files-lines", wrap && "wrap")} aria-label={t.content}>
        <div
          style={{
            height: virtual.getTotalSize(),
            position: "relative",
            fontFamily: font || undefined,
          }}
          className="m"
        >
          {items.map((row) => (
            <div
              key={row.key}
              ref={virtual.measureElement}
              data-index={row.index}
              className={cx("cl one", added && "a")}
              style={{ transform: `translateY(${row.start}px)` }}
            >
              <span>{row.index + 1}</span>
              <span>{highlight(rows[row.index] ?? "", path)}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
export function Content({
  item,
  path,
  position,
  added,
  font,
  wrap,
  cite,
}: {
  item: FileContent;
  path: string;
  position?: FilePosition;
  added: boolean;
  font: string;
  wrap: boolean;
  cite: Source["cite"];
}) {
  if (item.kind === "missing") return <Empty>{t.missing}</Empty>;
  if (item.kind === "binary") return <Empty>{t.binary}</Empty>;
  return (
    <>
      {item.truncated && <div className="files-message">{t.tooLarge}</div>}
      <Lines {...{ path, position, added, font, wrap, cite }} text={item.text} />
    </>
  );
}
