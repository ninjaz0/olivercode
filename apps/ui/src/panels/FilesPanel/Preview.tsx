import { lazy, Suspense, useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Empty, IconButton, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Session } from "../../render/session.ts";
import type { Raster } from "./image.ts";
import { format, load, type Source } from "./source.ts";
import { t } from "./text.ts";
import "./preview.css";

const MarkdownFile = lazy(() => import("./MarkdownFile.tsx"));
const Annotate = lazy(() => import("./Annotate.tsx"));
const Font = lazy(() => import("./Font.tsx"));
const Media = lazy(() => import("./Media.tsx"));
const Archive = lazy(() => import("./Archive.tsx"));
const Document = lazy(() => import("./Document.tsx"));
const Table = lazy(() => import("./Table.tsx"));
export const Pdf = lazy(() => import("./Pdf.tsx"));

export function Loading() {
  return (
    <Empty>
      <Spinner />
      {t.loading}
    </Empty>
  );
}
export function errorText(error: unknown) {
  const key = error instanceof Error ? error.message : "";
  return key === "limit"
    ? t.limit
    : key === "protected"
      ? t.protected
      : key === "unsupported"
        ? t.unsupported
        : key === "empty"
          ? t.emptyFile
          : t.invalid;
}
export function useBlob(blob?: Blob) {
  const [url, set] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const link = URL.createObjectURL(blob);
    set(link);
    return () => URL.revokeObjectURL(link);
  }, [blob]);
  return url;
}
export function Zoom({ value, set }: { value: number; set: (value: number) => void }) {
  return (
    <>
      <Button
        size="sm"
        aria-label={t.smaller}
        disabled={value <= 0.25}
        onClick={() => set(value - 0.25)}
      >
        −
      </Button>
      <Button size="sm" title={t.fit} onClick={() => set(1)}>
        {Math.round(value * 100)}%
      </Button>
      <Button
        size="sm"
        aria-label={t.larger}
        disabled={value >= 4}
        onClick={() => set(value + 0.25)}
      >
        +
      </Button>
    </>
  );
}
export function Picture({ file, path, cite }: Source) {
  const toast = useToast();
  const [photo, loaded] = useState<HTMLImageElement>();
  const [mode, change] = useState<"mark" | "crop">();
  const [image, set] = useState<Raster>();
  const [error, fail] = useState("");
  const [zoom, scale] = useState(1);
  const url = useBlob(image?.blob);
  useEffect(() => {
    const decoder = new Session<Blob, Raster>(
      new Worker(new URL("./image.worker.ts", import.meta.url), { type: "module" }),
    );
    let live = true;
    void decoder
      .request(file)
      .then(
        (result) => {
          if (live) set(result);
        },
        (e) => {
          if (live) fail(errorText(e));
        },
      )
      .finally(() => decoder.stop());
    return () => {
      live = false;
      decoder.stop();
    };
  }, [file]);
  if (error) return <Empty>{error}</Empty>;
  if (!image || !url) return <Loading />;
  return (
    <>
      <div className="fv-bar">
        <span className="k2 n">
          {image.width} × {image.height}
        </span>
        <span className="sp" />
        {!mode && (
          <>
            <IconButton
              icon="copy"
              label={t.copyImage}
              size="sm"
              disabled={!photo}
              onClick={async () => {
                try {
                  await navigator.clipboard.write([new ClipboardItem({ "image/png": image.blob })]);
                  toast(t.imageCopied);
                } catch {
                  toast(t.copyError);
                }
              }}
            />
            <Button size="sm" disabled={!photo} onClick={() => change("mark")}>
              {t.annotate}
            </Button>
            <Button size="sm" disabled={!photo} onClick={() => change("crop")}>
              {t.crop}
            </Button>
          </>
        )}
        <Zoom value={zoom} set={scale} />
      </div>
      {mode && photo ? (
        <Suspense fallback={<Loading />}>
          <Annotate
            image={photo}
            mode={mode}
            zoom={zoom}
            cite={cite}
            close={() => change(undefined)}
          />
        </Suspense>
      ) : (
        <div className="pb fv-picture">
          <img
            alt={path}
            src={url}
            onLoad={(e) => loaded(e.currentTarget)}
            style={{ width: `${zoom * 100}%` }}
          />
        </div>
      )}
    </>
  );
}

export function Fallback({
  path,
  size,
  open,
  reason,
}: {
  path: string;
  size?: number;
  open: () => void;
  reason?: string;
}) {
  return (
    <Empty>
      <bdi>
        {path.split(".").at(-1)?.toUpperCase()}{" "}
        {size !== undefined && ` · ${size.toLocaleString()} ${t.bytes}`}
      </bdi>
      {reason && <span className="k2">{reason}</span>}
      <Button onClick={open}>{t.open}</Button>
    </Empty>
  );
}

export function Preview({
  projectDir,
  path,
  cite,
  open,
}: {
  projectDir: string;
  path: string;
  cite: Source["cite"];
  open: () => void;
}) {
  const { files } = useClient();
  const [file, set] = useState<Blob>();
  const [error, fail] = useState("");
  const [size, measure] = useState<number>();
  const type = format(path);
  const limit = type?.limit ?? 0;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void load(files, projectDir, path, limit, signal, measure).then(
      (blob) => {
        if (!signal.aborted) set(blob);
      },
      (e) => {
        if (!signal.aborted) fail(errorText(e));
      },
    );
    return () => controller.abort();
  }, [files, projectDir, path, limit]);
  if (error) return <Fallback {...{ path, size, open, reason: error }} />;
  if (!file) return <Loading />;
  const source = { file, path, cite };
  if (type?.kind === "markdown")
    return (
      <Suspense fallback={<Loading />}>
        <MarkdownFile {...source} />
      </Suspense>
    );
  if (type?.kind === "font")
    return (
      <Suspense fallback={<Loading />}>
        <Font {...source} />
      </Suspense>
    );
  if (type?.kind === "media")
    return (
      <Suspense fallback={<Loading />}>
        <Media {...source} />
      </Suspense>
    );
  if (type?.kind === "archive")
    return (
      <Suspense fallback={<Loading />}>
        <Archive {...source} />
      </Suspense>
    );
  if (type?.kind === "document")
    return (
      <Suspense fallback={<Loading />}>
        <Document {...source} />
      </Suspense>
    );
  if (type?.kind === "table")
    return (
      <Suspense fallback={<Loading />}>
        <Table {...source} />
      </Suspense>
    );
  if (type?.kind === "pdf")
    return (
      <Suspense fallback={<Loading />}>
        <Pdf {...source} />
      </Suspense>
    );
  if (type?.kind === "image") return <Picture {...source} />;
  return <Fallback {...{ path, size, open }} />;
}
