import { createElement, useEffect, useRef, useState } from "react";
import { Empty } from "../../kit/basic.tsx";
import { Formula } from "../../render/Formula.tsx";
import type { Part } from "../../render/markdown.ts";
import { Session } from "../../render/session.ts";
import { Excerpt } from "./Excerpt.tsx";
import { errorText, Loading } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

function view({ tag, text, parts, term }: Part): React.ReactNode {
  if (term) return <Formula term={term} />;
  if (tag === "br" || tag === "hr") return createElement(tag);
  if (tag === "table")
    return (
      <div className="fv-scroll">
        <table>{createElement("tbody", null, ...(parts ?? []).map(view))}</table>
      </div>
    );
  if (text !== undefined && tag === "span") return text;
  return createElement(tag, null, text, ...(parts ?? []).map(view));
}
export default function MarkdownFile({ file, cite }: Source) {
  const [blocks, set] = useState<Part[]>();
  const [error, fail] = useState("");
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const job = new Session<Blob, Part[]>(
      new Worker(new URL("../../render/markdown.worker.ts", import.meta.url), { type: "module" }),
    );
    let live = true;
    void job
      .request(file, 5000)
      .then(
        (parts) => {
          if (live) set(parts);
        },
        (e) => {
          if (live) fail(errorText(e));
        },
      )
      .finally(() => job.stop());
    return () => {
      live = false;
      job.stop();
    };
  }, [file]);
  if (error) return <Empty>{error}</Empty>;
  if (!blocks) return <Loading />;
  return (
    <>
      <div className="fv-bar">
        <Excerpt root={root} place={t.body} cite={cite} />
      </div>
      {createElement(
        "article",
        { ref: root, className: "pb fv-article fv-markdown" },
        ...blocks.map(view),
      )}
    </>
  );
}
