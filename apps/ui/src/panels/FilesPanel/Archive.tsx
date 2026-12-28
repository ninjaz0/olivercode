import { useVirtualizer } from "@tanstack/react-virtual";
import { Suspense, useEffect, useRef, useState } from "react";
import { Button, Empty, Icon } from "../../kit/basic.tsx";
import { Session } from "../../render/session.ts";
import type { Member } from "./archive.ts";
import type { ArchiveResult, EntryPreview } from "./archive.worker.ts";
import { Excerpt } from "./Excerpt.tsx";
import { errorText, Loading, Pdf, Picture } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

export default function Archive({ file, cite }: Source) {
  const [list, show] = useState<Member[]>();
  const [entry, open] = useState<EntryPreview>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const worker = useRef<Session<Blob | number, ArchiveResult> | null>(null);
  const root = useRef<HTMLPreElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [focus, move] = useState(0);
  const rows = useVirtualizer({
    count: list?.length ?? 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => 36,
    overscan: 6,
  });
  useEffect(() => {
    const session = new Session<Blob | number, ArchiveResult>(
      new Worker(new URL("./archive.worker.ts", import.meta.url), { type: "module" }),
    );
    worker.current = session;
    void session.request(file).then(
      (items) => {
        if (session === worker.current && Array.isArray(items)) show(items);
      },
      (e) => {
        if (worker.current === session) fail(errorText(e));
      },
    );
    return () => {
      worker.current = null;
      session.stop();
    };
  }, [file]);
  async function read(id: number) {
    const session = worker.current;
    if (!session || busy) return;
    fail("");
    wait(true);
    try {
      const item = await session.request(id);
      if (!Array.isArray(item)) open(item);
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  function focusRow(i: number) {
    if (!list?.[i]) return;
    move(i);
    requestAnimationFrame(() => {
      rows.scrollToIndex(i, { align: "auto" });
      requestAnimationFrame(() =>
        scroll.current?.querySelector<HTMLButtonElement>(`[data-id="${i}"]`)?.focus(),
      );
    });
  }
  if (!list) return error ? <Empty>{error}</Empty> : <Loading />;
  if (entry) {
    const name = entry.member.name;
    const place = t.member(name, entry.member.id + 1);
    const forward: Source["cite"] = (where, text, png) =>
      cite([place, where].join(" · "), text, png);
    return (
      <>
        <div className="fv-bar">
          <Button
            size="sm"
            onClick={() => {
              open(undefined);
              focusRow(focus);
            }}
          >
            <Icon name="cl" size="s" />
            {t.contents}
          </Button>
          <bdi className="el">{name}</bdi>
          {"text" in entry && <Excerpt root={root} cite={cite} place={place} />}
        </div>
        {"text" in entry ? (
          <pre ref={root} className="pb fv-article m">
            {entry.text}
          </pre>
        ) : entry.kind === "image" ? (
          <Picture file={entry.blob} path={name} cite={forward} />
        ) : (
          <Suspense fallback={<Loading />}>
            <Pdf file={entry.blob} path={name} cite={forward} />
          </Suspense>
        )}
      </>
    );
  }
  if (!list.length) return <Empty>{t.emptyFile}</Empty>;
  return (
    <>
      <div className="fv-bar">
        <b>{t.entries(list.length)}</b>
        {busy && t.loading}
        {error && <span role="alert">{error}</span>}
      </div>
      <div className="pb" ref={scroll}>
        <div style={{ height: rows.getTotalSize(), position: "relative" }}>
          {rows.getVirtualItems().map((v) => {
            const item = list[v.index];
            if (!item) return null;
            const { id, name, dir, blocked, duplicate, size } = item;
            return (
              <button
                type="button"
                key={id}
                className="fv-member"
                title={name}
                style={{ top: v.start }}
                data-id={id}
                tabIndex={id === focus ? 0 : -1}
                aria-disabled={blocked || dir || busy}
                onFocus={() => move(id)}
                onKeyDown={(e) => {
                  const target = {
                    ArrowDown: id + 1,
                    ArrowUp: id - 1,
                    Home: 0,
                    End: list.length - 1,
                  }[e.key];
                  if (target !== undefined) {
                    e.preventDefault();
                    focusRow(target);
                  }
                }}
                onClick={() => {
                  if (!blocked && !dir) void read(id);
                }}
              >
                <Icon name={dir ? "folder" : "file"} size="s" />
                <bdi className="el">{name}</bdi>
                {duplicate && <span className="k2">{t.duplicate(id + 1)}</span>}
                <span className="sp" />
                <span className="k2 n">{blocked ? t.blocked : !dir && t.size(size)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
