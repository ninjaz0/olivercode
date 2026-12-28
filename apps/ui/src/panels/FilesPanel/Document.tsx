import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Button, Empty, IconButton } from "../../kit/basic.tsx";
import { Session } from "../../render/session.ts";
import type { Block, Reading, ReadRequest } from "./documents.ts";
import { Excerpt } from "./Excerpt.tsx";
import { errorText, Loading, useBlob } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

function Illustration({ blob }: { blob: Blob }) {
  const url = useBlob(blob);
  return url ? <img src={url} alt={t.illustration} loading="lazy" /> : null;
}
function keyed<T>(items: T[], render: (item: T) => ReactNode) {
  return items
    .map((item, id) => ({ item, id }))
    .map(({ item, id }) => <Fragment key={id}>{render(item)}</Fragment>);
}

function render(block: Block) {
  switch (block.kind) {
    case "title":
      return <h3>{block.value}</h3>;
    case "note":
      return <p className="k2">{block.value}</p>;
    case "p":
      return <p>{block.value}</p>;
    case "code":
      return <pre className="m">{block.value}</pre>;
    case "image":
      return <Illustration blob={block.blob} />;
    case "table":
      return (
        <div className="fv-scroll">
          <table>
            <tbody>
              {keyed(block.rows, (row) => (
                <tr>
                  {keyed(row, (v) => (
                    <td>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}
export default function Document({ file, path, cite }: Source) {
  const root = useRef<HTMLElement>(null);
  const [page, show] = useState<Reading>();
  const [error, fail] = useState("");
  const [busy, load] = useState(true);
  const worker = useRef<Session<ReadRequest, Reading> | null>(null);
  useEffect(() => {
    const session = new Session<ReadRequest, Reading>(
      new Worker(new URL("./document.worker.ts", import.meta.url), { type: "module" }),
    );
    worker.current = session;
    void session
      .request({ file, path }, 15000)
      .then(
        (result) => {
          if (worker.current === session) show(result);
        },
        (e) => {
          if (worker.current === session) fail(errorText(e));
        },
      )
      .finally(() => {
        if (worker.current === session) load(false);
      });
    return () => {
      worker.current = null;
      session.stop();
    };
  }, [file, path]);
  async function turn(index: number) {
    const job = worker.current;
    if (!job || busy) return;
    load(true);
    fail("");
    try {
      show(await job.request({ index }));
    } catch (e) {
      fail(errorText(e));
    } finally {
      load(false);
    }
  }
  if (!page) return busy ? <Loading /> : <Empty>{error}</Empty>;
  const { index, blocks, notice, names } = page;
  const place = names[index] ?? t.page(index + 1);
  return (
    <>
      <div className="fv-bar">
        {names.length > 1 && (
          <>
            <IconButton
              size="sm"
              icon="cl"
              label={t.previous}
              disabled={busy || index === 0}
              onClick={() => void turn(index - 1)}
            />
            <select
              value={index}
              aria-label={t.contents}
              disabled={busy}
              onChange={(e) => void turn(Number(e.target.value))}
            >
              {names.map((name) => (
                <option value={names.indexOf(name)} key={name}>
                  {name}
                </option>
              ))}
            </select>
            <IconButton
              size="sm"
              icon="cr"
              label={t.next}
              disabled={busy || index === names.length - 1}
              onClick={() => void turn(index + 1)}
            />
            <Button size="sm" onClick={() => cite(place)}>
              {t.quotePage}
            </Button>
          </>
        )}
        <Excerpt root={root} place={place} cite={cite} />
        <span className="k2">{notice}</span>
      </div>
      {busy ? (
        <Loading />
      ) : error ? (
        <Empty>{error}</Empty>
      ) : blocks.length ? (
        <article ref={root} key={index} className="pb fv-article">
          {keyed(blocks, render)}
        </article>
      ) : (
        <Empty>{t.emptyFile}</Empty>
      )}
    </>
  );
}
