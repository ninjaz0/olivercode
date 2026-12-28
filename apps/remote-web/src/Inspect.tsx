import { useEffect, useRef, useState } from "react";
import type { RemoteCall } from "../../../packages/contracts/src/remote.ts";
import { Button, Icon, IconButton, Spinner } from "../../ui/src/kit/basic.tsx";
import { visible } from "../../ui/src/pages/task/schema.ts";
import { CameraImage } from "./cards.tsx";
import { phone } from "./phone.ts";
import type { Reply } from "./session.ts";
import { words as w } from "./text.ts";

type Data = Reply<"files" | "file" | "changes" | "diff" | "preview">;
type Lines = Array<{ value: string; added?: boolean; removed?: boolean }>;
function Diff({ data }: { data: Reply<"diff"> }) {
  const [lines, set] = useState<Lines>();
  useEffect(() => {
    let live = true;
    void import("diff").then(({ diffLines }) => {
      if (live)
        set(
          diffLines(data.before ?? "", data.after ?? "", { timeout: 120, maxEditLength: 1500 }) ?? [
            { value: data.before ?? "", removed: true },
            { value: data.after ?? "", added: true },
          ],
        );
    });
    return () => {
      live = false;
    };
  }, [data]);
  if (!lines) return <Spinner />;
  return (
    <pre className="code">
      {lines.map((l, i) => (
        <span
          key={String(i) + l.value.slice(0, 6)}
          className={l.added ? "inserted" : l.removed ? "removed" : ""}
        >
          {visible(l.value)
            .split("\n")
            .map((line, j, all) =>
              line || j < all.length - 1
                ? `${(l.added ? "+ " : l.removed ? "− " : "  ") + line}\n`
                : "",
            )
            .join("")}
        </span>
      ))}
    </pre>
  );
}
export function Inspect({
  taskId,
  panel,
}: {
  taskId: string;
  panel: "changes" | "files" | "preview";
}) {
  const [result, set] = useState<Data>();
  const [path, open] = useState("");
  const [list, changes] = useState<Reply<"changes">["changes"]>([]);
  const [dir, folder] = useState("");
  const [retry, reload] = useState(new AbortController());
  const [error, fail] = useState("");
  const start = useRef<number>(0);
  const index = list.findIndex((c) => c.path === path);
  const previous = list[index - 1],
    next = list[index + 1];
  useEffect(() => {
    let live = true;
    if (retry.signal.aborted) return;
    fail("");
    set(undefined);
    const call: RemoteCall =
      panel === "preview"
        ? { type: panel, taskId }
        : path
          ? { type: panel === "changes" ? "diff" : "file", taskId, path }
          : panel === "files"
            ? { type: panel, taskId, path: dir }
            : { type: panel, taskId };
    if (panel === "changes" && path && list.find((c) => c.path === path)?.binary) {
      fail(w.binary);
      return;
    }
    void phone.query(call).then(
      (r) => {
        if (!live || retry.signal.aborted) return;
        if (r.type === "changes") {
          if (r.changes.length) changes(r.changes);
          if (r.changes[0]) open(r.changes[0].path);
        }
        if (
          r.type === "files" ||
          r.type === "file" ||
          r.type === "changes" ||
          r.type === "diff" ||
          r.type === "preview"
        )
          set(r);
      },
      (e) => {
        if (live && !retry.signal.aborted)
          fail(panel === "preview" ? w.noPreview : e.message || w.error);
      },
    );
    return () => {
      live = false;
    };
  }, [panel, taskId, path, dir, retry, list]);
  return (
    <section
      className="scroll inspect"
      onTouchStart={(e) => {
        start.current = e.touches[0]?.clientX ?? 0;
      }}
      onTouchEnd={(e) => {
        const delta = (e.changedTouches[0]?.clientX ?? 0) - start.current;
        if (delta > 75 && previous) open(previous.path);
        if (delta < -75 && next) open(next.path);
      }}
    >
      {panel === "changes" && list.length > 0 && (
        <div className="toolbar">
          <IconButton
            icon="cl"
            label={w.previous}
            disabled={!previous}
            onClick={() => previous && open(previous.path)}
          />
          <select aria-label={w.files} value={path} onChange={(e) => open(e.currentTarget.value)}>
            {list.map((c, i) => (
              <option key={c.path} value={c.path}>
                {i + 1}/{list.length} · {visible(c.path)}
              </option>
            ))}
          </select>
          <IconButton
            icon="cr"
            label={w.next}
            disabled={!next}
            onClick={() => next && open(next.path)}
          />
        </div>
      )}
      {panel === "files" && (dir || path) && (
        <Button onClick={() => (path ? open("") : folder(dir.split("/").slice(0, -1).join("/")))}>
          <Icon name="cl" />
          {w.back}
        </Button>
      )}
      {path && <p className="fileTitle">{visible(path)}</p>}
      {!error && !result && <Spinner />}
      {error && (
        <div role="alert">
          {error}{" "}
          <Button
            onClick={() => {
              retry.abort();
              reload(new AbortController());
            }}
          >
            {w.again}
          </Button>
        </div>
      )}
      {result?.type === "files" && (
        <>
          {!result.items.length && w.empty}
          {result.items.map((item) => (
            <button
              type="button"
              key={item.path}
              className="fileRow"
              onClick={() => (item.kind === "file" ? open(item.path) : folder(item.path))}
            >
              <Icon name={item.kind === "dir" ? "folder" : "file"} />
              {visible(item.name)}
            </button>
          ))}
          {result.truncated && w.partial}
        </>
      )}
      {result?.type === "file" && (
        <>
          {result.truncated && w.partial}
          {result.picture ? (
            <CameraImage src={`data:${result.picture.mimeType};base64,${result.picture.data}`} />
          ) : (
            <pre className="code">{result.text}</pre>
          )}
        </>
      )}
      {result?.type === "changes" && !result.changes.length && <p>{w.noChanges}</p>}
      {result?.type === "diff" && <Diff data={result} />}
      {result?.type === "preview" && (
        <>
          <CameraImage src={`data:image/jpeg;base64,${result.data}`} />
          <Button
            onClick={() => {
              retry.abort();
              reload(new AbortController());
            }}
          >
            <Icon name="reload" />
            {w.refresh}
          </Button>
        </>
      )}
    </section>
  );
}
