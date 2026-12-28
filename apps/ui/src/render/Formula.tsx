import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../app/settings.tsx";
import { IconButton } from "../kit/basic.tsx";
import { useToast } from "../kit/overlay.tsx";
import type { Element } from "../panels/FilesPanel/xml.ts";
import { type Expression, expressionPage, prepare } from "./expressions.ts";
import { Session } from "./session.ts";
import { r } from "./text.ts";
import type { Request, Result } from "./typeset.ts";
import "./render.css";

const queue = new Set<() => void>();
let running = 0;
function advance() {
  if (running < 2) queue.values().next().value?.();
}
function schedule(input: Request, show: (value: Result) => void) {
  let cancelled = false,
    worker: Session<Request, Result> | undefined;
  function start() {
    queue.delete(start);
    running++;
    const session = new Session<Request, Result>(
      new Worker(new URL("./typeset.worker.ts", import.meta.url), { type: "module" }),
    );
    worker = session;
    void session
      .request(input, 4000)
      .then(
        (value) => {
          if (!cancelled) show(value);
        },
        () => {},
      )
      .finally(() => {
        session.stop();
        running--;
        advance();
      });
  }
  if (queue.size < 128) queue.add(start);
  advance();
  return () => {
    cancelled = true;
    queue.delete(start);
    worker?.stop();
  };
}
function math(node: Element): React.ReactNode {
  return createElement(
    node.tag,
    node.attr,
    ...node.parts.map((part) => (typeof part === "string" ? part : math(part))),
  );
}
function Diagram({ svg, source }: { svg: string; source: string }) {
  const [url, set] = useState<string>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const link = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    set(link);
    fail(false);
    return () => URL.revokeObjectURL(link);
  }, [svg]);
  return url && !failed ? (
    <img src={url} alt={source} onError={() => fail(true)} />
  ) : (
    <code>{source}</code>
  );
}
export function Formula({ term }: { term: Expression }) {
  const [result, render] = useState<{ term: Expression; output: Result }>();
  const holder = useRef<HTMLSpanElement>(null);
  const [original, toggle] = useState(false);
  const toast = useToast();
  const { kind, content, block, source } = term;
  const { settings } = useSettings();
  const enabled = kind === "mermaid" || settings.mathRendering;
  const active = enabled && result?.term === term ? result.output : undefined;
  useEffect(() => {
    const host = holder.current;
    if (!host || !enabled) return;
    const app = host.closest(".win");
    let cancel: (() => void) | undefined;
    function run() {
      cancel?.();
      const dark = app?.getAttribute("data-theme") === "dark";
      cancel = schedule({ kind, content, block, dark }, (output) => render({ term, output }));
    }
    const theme = new MutationObserver(run);
    const visible = new IntersectionObserver(
      (entries) => {
        if (!entries.some((x) => x.isIntersecting)) return;
        visible.disconnect();
        run();
        if (app && kind === "mermaid")
          theme.observe(app, { attributes: true, attributeFilter: ["data-theme"] });
      },
      { rootMargin: "360px" },
    );
    const settle = setTimeout(() => visible.observe(host), 120);
    return () => {
      clearTimeout(settle);
      cancel?.();
      visible.disconnect();
      theme.disconnect();
    };
  }, [term, kind, content, block, enabled]);
  return (
    <span
      ref={holder}
      className={block ? "oc-formula block" : "oc-formula"}
      data-source={source}
      onCopy={(event) => {
        const selection = window.getSelection();
        if (
          selection?.rangeCount &&
          !event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer)
        )
          return;
        event.clipboardData.setData("text/plain", source);
        event.preventDefault();
      }}
    >
      {!active || original ? (
        <code className="m">{source}</code>
      ) : "math" in active ? (
        math(active.math)
      ) : (
        <Diagram svg={active.svg} source={source} />
      )}
      <span className="oc-math-tools">
        {active && (
          <IconButton
            size="sm"
            icon="file"
            label={original ? r.rendered : r.source}
            onClick={() => toggle(!original)}
          />
        )}
        <IconButton
          size="sm"
          icon="copy"
          label={r.copy}
          onClick={() =>
            void navigator.clipboard.writeText(source).then(
              () => toast(r.copied),
              () => toast(r.copyFailed),
            )
          }
        />
      </span>
    </span>
  );
}
export function useFormatted(text: string) {
  return useMemo(() => {
    const { terms, markdown } = prepare(text);
    function code({ children }: { children?: React.ReactNode }) {
      const term =
        typeof children === "string" && Object.hasOwn(terms, children)
          ? terms[children]
          : undefined;
      return term ? (
        <Formula term={term} />
      ) : (
        <code className="m" dir="ltr">
          {children}
        </code>
      );
    }
    function page(start: number, end: number) {
      return expressionPage(text, terms, start, end).map((item) =>
        typeof item === "string" ? item : <Formula key={item.start} term={item} />,
      );
    }
    return { markdown, code, page };
  }, [text]);
}
