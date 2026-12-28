import { useEffect, useRef, useState } from "react";
import { Button, Empty, IconButton, Spinner } from "../../kit/basic.tsx";
import { o } from "../organize/text.ts";
import { go } from "../route.ts";
import { TaskStatus } from "../shared.tsx";
import { useApp, useStore, useTaskDetail } from "../store.ts";
import { text } from "../text.ts";
import { alongside, dropPeer, type TaskRoute } from "./companion.ts";
import { Switcher } from "./Switcher.tsx";

function Transcript({ id }: { id: string }) {
  const detail = useTaskDetail(id);
  const store = useStore();
  const task = useApp((s) => s.tasks.get(id));
  const error = useApp((s) => s.detailErrors?.has(id));
  const scroll = useRef<HTMLDivElement>(null);
  const tail = useRef(true);
  const entries = detail?.entries;
  useEffect(() => {
    if (entries && tail.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [entries]);
  if (!task) return <Empty>{text.lostTask}</Empty>;
  if (!entries)
    return (
      <Empty>
        {error ? <Button onClick={() => void store.open(id)}>{text.retry}</Button> : <Spinner />}
      </Empty>
    );
  return (
    <>
      <div className="f oc-peer-title">
        <TaskStatus task={task} />
        <span className="sp" />
        <Button size="sm" onClick={() => go({ page: "task", taskId: id })}>
          {o.openMain}
        </Button>
      </div>
      <div
        ref={scroll}
        className="oc-transcript"
        onScroll={(e) => {
          const el = e.currentTarget;
          tail.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 32;
        }}
      >
        {entries.map((entry) =>
          entry.kind === "message" && (entry.role === "user" || entry.role === "assistant") ? (
            <article key={entry.entryId} data-role={entry.role}>
              <b className="k3 t12">{entry.role === "user" ? o.you : o.agent}</b>
              <p>{entry.text}</p>
              <button
                type="button"
                className="bl t12"
                onClick={() => go({ page: "task", taskId: id, entryId: entry.entryId })}
              >
                {o.locate}
              </button>
            </article>
          ) : null,
        )}
      </div>
    </>
  );
}
export function Split({ route }: { route: TaskRoute }) {
  const tasks = useApp((s) => s.tasks);
  const [choose, set] = useState(false);
  const id = route.beside;
  if (!id) return null;
  return (
    <aside className="right pn oc-overview oc-split" aria-label={o.alongside}>
      <div className="ph">
        <div className="f oc-peer-tabs">
          {(route.peers ?? [id]).map((key) => (
            <button
              type="button"
              className="el"
              aria-pressed={id === key}
              key={key}
              onClick={() => alongside(key)}
            >
              {tasks.get(key)?.title ?? text.lostTask}
            </button>
          ))}
        </div>
        <span className="sp" />
        <IconButton icon="plus" label={o.splitNew} onClick={() => set(true)} />
        <IconButton icon="x" label={o.close} onClick={() => go(dropPeer(route, id))} />
      </div>
      <Transcript key={id} id={id} />
      {choose && <Switcher mode="alongside" close={() => set(false)} />}
    </aside>
  );
}
