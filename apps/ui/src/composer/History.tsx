import { useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Dialog } from "../app/Dialog.tsx";
import { menuKeys } from "../app/shared.tsx";
import { flow as f, query, type Result } from "../app/workflows.ts";
import { Button, Spinner } from "../kit/basic.tsx";
import { useToast } from "../kit/overlay.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import type { DraftStore } from "./draft.ts";
import { recalled } from "./history.ts";
import { words } from "./text.ts";

export function History({
  draft,
  taskId,
  close,
}: {
  draft: DraftStore;
  taskId?: string;
  close: () => void;
}) {
  const [request, read] = useState<{ taskId?: string; beforeEntryId?: string }>({ taskId });
  const scope = request.taskId;
  const { engine } = useClient();
  const [page, set] = useState<Result<"prompt_history"> | null>();

  const toast = useToast();
  const keys = useKeys();
  const list = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    let active = true;
    void query(engine, {
      type: "prompt_history",
      ...request,
      limit: 20,
    }).then(
      (r) => {
        if (active) set(r);
      },
      () => {
        if (active) set(null);
      },
    );
    return () => {
      active = false;
    };
  }, [request, engine]);
  useEffect(() => {
    if (!page) return;
    const frame = requestAnimationFrame(() => list.current?.querySelector("button")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [page]);
  return (
    <Dialog
      title={f.history}
      busy={false}
      onClose={close}
      body={f.historyHint(keys.keys("promptHistory").join(" "))}
    >
      {taskId && (
        <div className="f">
          {[taskId, undefined].map((id) => (
            <Button
              key={id ?? ""}
              size="sm"
              kind={scope === id ? "primary" : undefined}
              onClick={() => {
                if (scope === id) return;
                set(undefined);
                read({ taskId: id });
              }}
            >
              {id ? f.only : f.all}
            </Button>
          ))}
        </div>
      )}
      <fieldset
        className="oc-flow-list oc-history"
        ref={list}
        aria-label={f.history}
        onKeyDown={(e) => {
          if (e.key !== "Tab") menuKeys(e);
        }}
      >
        {page === undefined ? (
          <Spinner />
        ) : page === null ? (
          <Button
            size="sm"
            onClick={() => {
              set(undefined);
              read({ ...request });
            }}
          >
            {f.retry}
          </Button>
        ) : page.items.length === 0 ? (
          f.empty
        ) : (
          page.items.map((row) => {
            const { files, missing } = recalled(row, taskId);
            return (
              <button
                type="button"
                key={row.entryId}
                className="oc-flow-line"
                onClick={() => {
                  const d = draft.get();
                  if ((d.parts.length || d.text) && d.stack.length >= 100)
                    return toast(words.stackFull);
                  draft.replace(row.text, files);
                  close();
                  if (missing) toast(f.missing(missing));
                }}
              >
                <span>{row.text}</span>
                <small className="k3 n">
                  {new Date(row.at).toLocaleString("zh-CN")}
                  {!!files.length && ` · ${f.files(files.length)}`}
                </small>
                {!!missing && <small className="am">{f.missing(missing)}</small>}
              </button>
            );
          })
        )}
        {page?.nextBeforeEntryId && (
          <Button
            size="sm"
            onClick={() => {
              set(undefined);
              read({ taskId: scope, beforeEntryId: page.nextBeforeEntryId });
            }}
          >
            {f.more}
          </Button>
        )}
      </fieldset>
    </Dialog>
  );
}
