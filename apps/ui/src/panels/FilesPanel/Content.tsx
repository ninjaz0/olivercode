import type { FileContent } from "@olivercode/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useMemo, useRef } from "react";
import { Empty } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { useTerminalLocation } from "../TerminalPanel/location.ts";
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
  text,
  added,
  font,
  wrap,
}: {
  path: string;
  text: string;
  added: boolean;
  font: string;
  wrap: boolean;
}) {
  const box = useRef<HTMLElement>(null);
  const rows = useMemo(() => text.split(/\r\n?|\n/), [text]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    estimateSize: () => 20,
    overscan: 12,
  });
  useTerminalLocation(path, box, rows, virtual);
  return (
    <section ref={box} className={cx("pb files-lines", wrap && "wrap")} aria-label={t.content}>
      <div
        style={{
          height: virtual.getTotalSize(),
          position: "relative",
          fontFamily: font || undefined,
        }}
        className="m"
      >
        {virtual.getVirtualItems().map((row) => (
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
  );
}
export function Content({
  item,
  path,
  added,
  font,
  wrap,
}: {
  item: FileContent;
  path: string;
  added: boolean;
  font: string;
  wrap: boolean;
}) {
  if (item.kind === "missing") return <Empty>{t.missing}</Empty>;
  if (item.kind === "binary")
    return item.data && /^image\/(png|jpeg|gif|webp)$/.test(item.mimeType) ? (
      <div className="pb files-picture">
        <img alt={path} src={`data:${item.mimeType};base64,${item.data}`} />
      </div>
    ) : (
      <Empty>{t.binary}</Empty>
    );
  return (
    <>
      {item.truncated && <div className="files-message">{t.tooLarge}</div>}
      <Lines {...{ path, added, font, wrap }} text={item.text} />
    </>
  );
}
