import type { ContextInfo, Task } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { currentRoute, go } from "../../app/route.ts";
import { draftFor } from "../../composer/draft.ts";
import { Button, Icon, Meter, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { t } from "./text.ts";

export function openContext(taskId: string) {
  const route = currentRoute();
  if (route.page === "task" && route.taskId === taskId) go({ ...route, open: "context" });
}
export function ContextLink() {
  const route = currentRoute();
  if (route.page !== "task") return null;
  return (
    <button type="button" className="mi" onClick={() => openContext(route.taskId)}>
      <Icon name="box" />
      {t.contextInfo}
    </button>
  );
}
export function ContextSheet({ task }: { task: Task }) {
  const client = useClient();
  const toast = useToast();
  const [offset, page] = useState(0);
  const [entryId, choose] = useState<string>();
  const [position, seek] = useState(0);
  const [info, show] = useState<ContextInfo>();
  const [failed, fail] = useState(false);
  const { taskId } = task;
  useEffect(() => {
    let live = true;
    fail(false);
    show(undefined);
    void client.engine
      .request({ type: "context_info", taskId, offset: entryId ? position : offset, entryId })
      .then((r) => {
        if (!live) return;
        if (r.type === "context_info") show(r);
        else fail(true);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [client, taskId, offset, entryId, position]);
  const close = () => {
    const route = currentRoute();
    if (route.page === "task" && route.taskId === taskId) go({ ...route, open: undefined });
  };
  const excerpt = info?.excerpts[0]?.text;
  const parts = info?.bytes;
  const maximum = Math.max(1, ...Object.values(parts ?? {}));
  const used = info?.used ?? 0;
  return (
    <Sheet label={t.contextInfo} onClose={close} width={480} className="oc-context-info">
      <div className="f">
        <b>{t.contextInfo}</b>
        <span className="sp" />
        <Button size="sm" onClick={close}>
          {t.close}
        </Button>
      </div>
      {failed ? (
        <div role="alert">{t.unavailable}</div>
      ) : !info || !parts ? (
        <Spinner />
      ) : (
        <>
          {info.size ? (
            <>
              <div className="f n">
                <span>{t.contextWindow}</span>
                <span className="sp" />
                {t.contextUsed(used, info.size)}
              </div>
              <Meter percent={Math.min(100, (100 * used) / info.size)} />
            </>
          ) : (
            <span className="k2">{t.noUsage}</span>
          )}
          <b>{t.contextBytes}</b>
          {(["requests", "replies", "tools", "attachments"] as const)
            .toSorted((a, b) => parts[b] - parts[a])
            .map((k) => (
              <div key={k} className="f n">
                <span className="sp">{t.contextKinds[k]}</span>
                <Meter width={130} percent={(100 * parts[k]) / maximum} />
                <span>{t.bytes(parts[k])}</span>
              </div>
            ))}
          {!!info.skipped && <b>{t.omitted(info.skipped)}</b>}
          {entryId ? (
            <>
              <div className="oc-excerpt">{excerpt || t.sourceGone}</div>
              <div className="f">
                <Button
                  size="sm"
                  onClick={() => {
                    choose(undefined);
                    seek(0);
                  }}
                >
                  {t.allExcerpts}
                </Button>
                <Button size="sm" disabled={!position} onClick={() => seek(position - 8192)}>
                  {t.prev}
                </Button>
                <Button
                  size="sm"
                  disabled={!info.excerpts[0]?.more}
                  onClick={() => seek(position + 8192)}
                >
                  {t.next}
                </Button>
                <span className="sp" />
                <Button
                  size="sm"
                  kind="primary"
                  disabled={!excerpt}
                  onClick={async () => {
                    const r = await client.engine
                      .request({ type: "context_info", taskId, offset: position, entryId })
                      .catch(() => undefined);
                    if (!excerpt || r?.type !== "context_info" || r.excerpts[0]?.text !== excerpt)
                      return toast(t.sourceGone);
                    const draft = draftFor(client, taskId);
                    draft.add({
                      id: crypto.randomUUID(),
                      label: t.historyText,
                      reference: [
                        t.historyText,
                        ...excerpt.split(/\r?\n/).map((line) => `> ${line}`),
                      ].join("\n"),
                    });
                    close();
                    draft.requestFocus();
                  }}
                >
                  {t.toDraft}
                </Button>
              </div>
            </>
          ) : (
            <>
              {info.excerpts.map((e) => (
                <button
                  className="mi el"
                  type="button"
                  key={e.entryId}
                  onClick={() => choose(e.entryId)}
                >
                  <span className="el">{e.text}</span>
                  <span className="sp" />
                  <Icon name="cr" />
                </button>
              ))}
              {info.skipped > 10 && (
                <div className="f">
                  <Button size="sm" disabled={!offset} onClick={() => page(offset - 10)}>
                    {t.prev}
                  </Button>
                  <Button
                    size="sm"
                    disabled={offset + 10 >= info.skipped}
                    onClick={() => page(offset + 10)}
                  >
                    {t.next}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </Sheet>
  );
}
