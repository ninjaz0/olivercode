import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RemoteEntry } from "../../../packages/contracts/src/remote.ts";
import { Button, IconButton, Segmented, Spinner } from "../../ui/src/kit/basic.tsx";
import { Composer } from "./Composer.tsx";
import { Card } from "./cards.tsx";
import { Inspect } from "./Inspect.tsx";
import { phone, usePhone } from "./phone.ts";
import { ActionMenu } from "./Tasks.tsx";
import { words as w } from "./text.ts";

type Panel = "dialog" | "files" | "preview" | "changes";
function messages(entries: RemoteEntry[]) {
  const out: RemoteEntry[] = [],
    pending: RemoteEntry[] = [];
  for (const e of entries) {
    if ((e.kind === "question" || e.kind === "approval") && e.status === "pending") {
      pending.push(e);
      continue;
    }
    const last = out.at(-1);
    if (
      e.kind === "message" &&
      last?.kind === "message" &&
      e.messageId &&
      e.messageId === last.messageId &&
      e.turnId === last.turnId &&
      e.role === last.role &&
      !e.pictures?.length &&
      !e.visual
    )
      out[out.length - 1] = { ...last, text: last.text + e.text };
    else out.push(e);
  }
  return [...out, ...pending];
}
export function Detail({ id }: { id: string }) {
  const { cache, detail, online } = usePhone();
  const [panel, select] = useState<Panel>("dialog");
  const [actions, open] = useState(false);
  const [writing, compose] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const task = cache?.list?.tasks.find((t) => t.taskId === id);
  const entries = useMemo(
    () => messages([...(detail?.previous ?? []), ...(detail?.entries ?? [])]),
    [detail?.previous, detail?.entries],
  );
  const pending = entries.some(
    (e) => (e.kind === "question" || e.kind === "approval") && e.status === "pending",
  );
  useLayoutEffect(() => {
    const node = area.current;
    if (!node || !entries.length) return;
    if (follow.current && panel === "dialog") {
      const card = node.querySelector<HTMLElement>(".need");
      node.scrollTop =
        card && card.offsetHeight > node.clientHeight ? card.offsetTop - 8 : node.scrollHeight;
    }
  }, [entries, panel]);
  if (!task)
    return (
      <>
        <Button onClick={phone.back}>{w.back}</Button>
        <p>{w.missing}</p>
      </>
    );
  const options: { label: string; value: Panel }[] = [{ label: w.dialog, value: "dialog" }];
  if (phone.has("changes")) options.push({ label: w.changes, value: "changes" });
  if (phone.has("files")) options.push({ label: w.files, value: "files" });
  if (phone.has("preview")) options.push({ label: w.view, value: "preview" });
  const writer =
    phone.can("compose") &&
    phone.has("send") &&
    !task.desktopOnly &&
    task.box !== "archived" &&
    (!["running", "queued"].includes(task.state) || phone.has("queue"));
  return (
    <>
      <header className="toolbar">
        <IconButton icon="cl" label={w.back} onClick={phone.back} />
        <div className="el">
          <b>{task.title}</b>
          <small className="el">
            {[task.source?.name ?? cache?.host.name, task.projectName].filter(Boolean).join(" · ")}
          </small>
        </div>
        {phone.can("compose") && phone.has("set_box") && (
          <IconButton icon="more" label={w.more} onClick={() => open(true)} />
        )}
      </header>
      {actions && <ActionMenu task={task} close={() => open(false)} />}
      {!phone.can("details") ? (
        <p className="empty">{w.readOnly}</p>
      ) : (
        <>
          {options.length > 1 && (
            <Segmented
              label={w.open}
              options={options}
              value={panel}
              wide
              onChange={(v) => {
                follow.current = true;
                select(v);
              }}
            />
          )}
          {panel === "dialog" ? (
            <>
              <div
                className="scroll conversation"
                ref={area}
                onScroll={(e) => {
                  const n = e.currentTarget;
                  follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 48;
                }}
              >
                {!detail && <div className="empty">{online ? <Spinner /> : w.offline}</div>}
                {detail?.older && (
                  <Button
                    onClick={() => {
                      follow.current = false;
                      void phone.older();
                    }}
                  >
                    {w.older}
                  </Button>
                )}
                {detail && entries.length === 0 && !task.desktopOnly && (
                  <p>
                    {["awaiting_answer", "awaiting_approval"].includes(task.state)
                      ? w.deskForm
                      : w.empty}
                  </p>
                )}
                {entries.map((e) => (
                  <Card key={e.entryId} task={task} entry={e} />
                ))}
                {task.desktopOnly && <p>{w.login}</p>}
                {task.state === "awaiting_answer" && !pending && detail && <p>{w.login}</p>}
                {task.planReady && (
                  <p>
                    {w.ready} · {w.onlyDesktop}
                  </p>
                )}
              </div>
              {writer &&
                (pending && !writing ? (
                  <button type="button" className="writeLink" onClick={() => compose(true)}>
                    {w.continue}
                  </button>
                ) : (
                  <Composer task={task} />
                ))}
            </>
          ) : (
            <Inspect key={panel} taskId={id} panel={panel} />
          )}
        </>
      )}
    </>
  );
}
