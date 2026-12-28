import {
  AnnotationMode,
  GlobalWorkerOptions,
  getDocument,
  PasswordResponses,
  type PDFDocumentProxy,
  PDFWorker,
  TextLayer,
} from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { Button, Empty, IconButton, Spinner } from "../../kit/basic.tsx";
import { Area, crop, describe, initialArea } from "./Area.tsx";
import { Excerpt } from "./Excerpt.tsx";
import { errorText, Loading, Zoom } from "./Preview.tsx";
import type { Source } from "./source.ts";
import { t } from "./text.ts";

class OfflineData {
  async fetch({ filename }: { filename: string }) {
    const { default: files } = await import("virtual:pdf-resources");
    const data = files[filename];
    if (!Object.hasOwn(files, filename) || !data) throw new Error("missing");
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  }
}
type Unlock = { wrong: boolean; submit: (value: string) => void };
export default function Pdf({ file, cite }: Source) {
  const [doc, ready] = useState<PDFDocumentProxy>();
  const [error, fail] = useState("");
  const [pass, ask] = useState<Unlock>();
  const [number, go] = useState(1);
  const [zoom, scale] = useState(1);
  const [query, find] = useState("");
  const [hits, results] = useState<number[]>();
  const [searching, search] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const turn = useRef(0);
  const stopped = !!error;
  useEffect(() => {
    if (stopped) return;
    let live = true;
    const parser = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
    const paint = new Worker(new URL("./page.worker.ts", import.meta.url), { type: "module" });
    const worker = PDFWorker.create({ port: parser, verbosity: 0 });
    let job: ReturnType<typeof getDocument> | undefined;
    function stop() {
      live = false;
      turn.current++;
      clearTimeout(timer);
      void job?.destroy().catch(() => {});
      worker.destroy();
      parser.terminate();
      paint.terminate();
    }
    function expired() {
      if (live) fail(t.invalid);
      stop();
    }
    let timer = setTimeout(expired, 15000);
    parser.onerror = paint.onerror = expired;
    void file
      .arrayBuffer()
      .then(async (data) => {
        if (!live) return;
        GlobalWorkerOptions.rendererPorts = [paint];
        try {
          job = getDocument({
            data,
            worker,
            verbosity: 0,
            useWasm: false,
            useWorkerFetch: false,
            enableXfa: false,
            BinaryDataFactory: OfflineData,
            maxImageSize: 16000000,
            canvasMaxAreaInBytes: 64000000,
          });
        } finally {
          GlobalWorkerOptions.rendererPorts = [];
        }
        job.onPassword = (submit: (s: string) => void, reason: number) => {
          clearTimeout(timer);
          if (live)
            ask({
              wrong: reason === PasswordResponses.INCORRECT_PASSWORD,
              submit: (value) => {
                ask(undefined);
                timer = setTimeout(expired, 15000);
                submit(value);
              },
            });
        };
        const document = await job.promise;
        clearTimeout(timer);
        if (document.numPages > 5000) throw new Error("limit");
        if (live) ready(document);
      })
      .catch((e) => {
        if (live) {
          fail(errorText(e));
          stop();
        }
      });
    return stop;
  }, [file, stopped]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && field.current) {
        e.preventDefault();
        e.stopPropagation();
        field.current.select();
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  async function lookup(doc: PDFDocumentProxy) {
    if (hits?.length) {
      go(hits.find((n) => n > number) ?? hits[0] ?? number);
      return;
    }
    const token = ++turn.current;
    const needle = query.trim().toLowerCase();
    if (!needle) return;
    search(true);
    const found: number[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      if (turn.current === token) fail(t.limit);
    }, 20000);
    try {
      for (let n = 1; n <= doc.numPages; n++) {
        if (turn.current !== token) return;
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const text = content.items.map((item) => ("str" in item ? item.str : "")).join("");
        size += text.length;
        if (size > 16000000) throw new Error("limit");
        if (text.toLowerCase().includes(needle)) found.push(n);
        if (n !== number) page.cleanup();
      }
      if (turn.current === token) {
        results(found);
        go(found[0] ?? number);
      }
    } catch (e) {
      if (turn.current === token) fail(errorText(e));
    } finally {
      clearTimeout(timer);
      if (turn.current === token) search(false);
    }
  }
  if (error) return <Empty>{error}</Empty>;
  if (pass)
    return (
      <form
        className="fv-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.querySelector("input");
          if (input) {
            pass.submit(input.value);
            input.value = "";
          }
        }}
      >
        {pass.wrong && <span role="alert">{t.wrong}</span>}
        <input
          type="password"
          autoComplete="off"
          aria-label={t.password}
          placeholder={t.password}
          required
        />
        <Button type="submit">{t.unlock}</Button>
        <Button
          onClick={() => {
            ask(undefined);
            fail(t.protected);
          }}
        >
          {t.cancel}
        </Button>
      </form>
    );
  if (!doc) return <Loading />;
  return (
    <>
      <div className="fv-bar">
        <IconButton
          icon="cl"
          size="sm"
          label={t.previous}
          disabled={number <= 1}
          onClick={() => go(number - 1)}
        />
        <input
          key={number}
          type="number"
          aria-label={t.pageNumber}
          min={1}
          max={doc.numPages}
          defaultValue={number}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const value = e.currentTarget.valueAsNumber;
            if (Number.isInteger(value) && value > 0 && value <= doc.numPages) go(value);
            else e.currentTarget.value = String(number);
          }}
        />{" "}
        / {doc.numPages}
        <IconButton
          icon="cr"
          size="sm"
          label={t.next}
          disabled={number >= doc.numPages}
          onClick={() => go(number + 1)}
        />
        <span className="sp" />
        <Zoom value={zoom} set={scale} />
      </div>
      <form
        className="fv-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void lookup(doc);
        }}
      >
        <input
          ref={field}
          type="search"
          aria-label={t.search}
          placeholder={t.search}
          maxLength={256}
          value={query}
          onChange={(e) => {
            turn.current++;
            find(e.target.value);
            results(undefined);
            search(false);
          }}
        />
        <Button type="submit" size="sm" disabled={!query.trim() || searching}>
          {searching ? <Spinner /> : t.find}
        </Button>
        {hits && (
          <span role="status">
            {hits.length ? `${hits.indexOf(number) + 1}/${hits.length}` : t.noHit}
          </span>
        )}
      </form>
      <Page
        key={number}
        {...{ doc, number, zoom, cite, fail }}
        highlight={hits?.includes(number) ? query.trim() : ""}
      />
    </>
  );
}

function Page({
  doc,
  number,
  zoom,
  cite,
  fail,
  highlight,
}: {
  doc: PDFDocumentProxy;
  number: number;
  zoom: number;
  cite: Source["cite"];
  fail: (s: string) => void;
  highlight: string;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  const [ready, set] = useState(false);
  const [empty, blank] = useState(false);
  const [select, mode] = useState(false);
  const [area, update] = useState(initialArea);
  const place = t.page(number);
  useEffect(() => {
    const host = paper.current?.closest(".fv-paper");
    if (!host) return;
    const observer = new ResizeObserver(() => resize(Math.max(160, host.clientWidth - 24)));
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const host = paper.current;
    if (!width || !host) return;
    let live = true;
    let cancel: (() => void) | undefined;
    set(false);
    const timeout = setTimeout(() => fail(t.limit), 15000);
    void doc
      .getPage(number)
      .then(async (page) => {
        if (!live) return;
        const natural = page.getViewport({ scale: 1 });
        const scale = (width * zoom) / natural.width;
        const viewport = page.getViewport({ scale });
        const { width: w, height: h } = viewport;
        if (!Number.isFinite(w * h) || w * h <= 0 || w > 10000 || h > 16000)
          throw new Error("limit");
        const ratio = Math.min(2, Math.sqrt(8000000 / (w * h)), 8192 / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(w * ratio));
        canvas.height = Math.max(1, Math.floor(h * ratio));
        const text = document.createElement("div");
        text.className = "fv-text";
        text.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
        const render = page.render({
          canvas,
          viewport,
          annotationMode: AnnotationMode.DISABLE,
          transform: [ratio, 0, 0, ratio, 0, 0],
        });
        cancel = () => render.cancel();
        const [, content] = await Promise.all([render.promise, page.getTextContent()]);
        if (!live) return;
        if (content.items.length > 20000) throw new Error("limit");
        const layer = new TextLayer({ container: text, textContentSource: content, viewport });
        cancel = () => layer.cancel();
        await layer.render();
        if (!live) return;
        host.style.width = `${w}px`;
        host.style.height = `${h}px`;
        host.replaceChildren(canvas, text);
        blank(!content.items.some((item) => "str" in item && item.str.trim()));
        set(true);
        clearTimeout(timeout);
        cancel = () => page.cleanup();
      })
      .catch((e) => {
        if (live) fail(errorText(e));
      });
    return () => {
      live = false;
      cancel?.();
      clearTimeout(timeout);
    };
  }, [doc, number, width, zoom, fail]);
  useEffect(() => {
    if (!ready) return;
    const spans = paper.current?.querySelectorAll(".fv-text span");
    if (!spans) return;
    for (const span of spans)
      span.classList.toggle(
        "found",
        !!highlight && !!span.textContent?.toLowerCase().includes(highlight.toLowerCase()),
      );
  }, [ready, highlight]);
  return (
    <>
      <div className="fv-bar">
        <Button size="sm" onClick={() => cite(place)}>
          {t.quotePage}
        </Button>
        <Excerpt root={paper} place={place} cite={cite} />
        <Button size="sm" disabled={!ready} aria-pressed={select} onClick={() => mode(!select)}>
          {select ? t.cancel : t.crop}
        </Button>
        {select && (
          <Button
            size="sm"
            kind="primary"
            disabled={!ready || !area.w || !area.h}
            onClick={() => {
              const canvas = paper.current?.querySelector("canvas");
              if (canvas)
                try {
                  cite(`${place} · ${describe(area)}`, undefined, crop(canvas, area));
                } catch {
                  fail(t.attachError);
                }
            }}
          >
            {t.sendCrop}
          </Button>
        )}
        {!ready ? <Spinner /> : empty && <span className="k2">{t.noText}</span>}
      </div>
      <div className="pb fv-paper">
        <div style={{ position: "relative", width: "fit-content", margin: "auto" }}>
          <div ref={paper} style={{ position: "relative" }} />
          {select && ready && <Area value={area} set={update} />}
        </div>
      </div>
    </>
  );
}
