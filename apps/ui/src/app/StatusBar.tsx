import { lazy, Suspense, useState } from "react";
import { Icon, Meter, Spinner } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../kit/overlay.tsx";
import { counts } from "./Header.tsx";
import { meters } from "./quota.ts";
import { useRoute } from "./route.ts";
import { useSettings } from "./settings.tsx";
import { agentIcon, agentName, clock } from "./shared.tsx";
import { useApp, useStore } from "./store.ts";
import { text } from "./text.ts";

const GitFooter = lazy(() =>
  import("../pages/pr/TaskActions.tsx").then((m) => ({ default: m.TaskFooter })),
);
const ProjectDialogs = lazy(() =>
  import("../pages/git/Projects.tsx").then((m) => ({ default: m.ProjectDialogs })),
);

function Backup({ id }: { id: string }) {
  const { settings } = useSettings();
  const task = useApp((s) => s.tasks.get(id));
  const turnId = task?.turnId;
  const turn = useApp((s) => s.details.get(id)?.turns.findLast((t) => t.turnId === turnId));
  const progress = useApp((s) => s.details.get(id)?.progress);
  const copying =
    progress?.copying || (task?.workspace.kind === "copy" && task.workspace.state === "preparing");
  if (copying || task?.recording || task?.backingUp)
    return (
      <span className="g">
        <Spinner />
        {copying ? text.copying : task?.recording ? text.recording : text.backing}
      </span>
    );
  if (turn?.noBackup || task?.backupSkipped) return <span className="g am el">{text.noUndo}</span>;
  const value = turn?.undone
    ? text.undone
    : turn?.backedUpAt !== undefined
      ? text.backup(clock(turn.backedUpAt, settings.clock))
      : turn?.before
        ? text.backed
        : null;
  return (
    value && (
      <span className="g">
        <Icon name="undo" size="s" />
        {value}
      </span>
    )
  );
}
export function resetTime(time: string, mode: "12" | "24" | "local") {
  const date = new Date(time);
  return text.reset(
    date.toDateString() === new Date().toDateString() ? clock(+date, mode) : text.monthDay(date),
  );
}
export function QuotaList() {
  const { settings } = useSettings();
  const agents = useApp((s) => s.agents);
  return (
    <>
      {[...agents].map(([id, { quota }]) => {
        const list = meters(quota, settings.quotaDisplay);
        return (
          <div className="oc-agent" key={id}>
            <div className="f">
              <Icon name={agentIcon(id)} />
              <b className="el">{agentName(id)}</b>
              {!list.length && (
                <>
                  <span className="sp" />
                  <span className="k3 t12">{text.unknownQuota}</span>
                </>
              )}
            </div>
            {list.map((m) => (
              <div key={m.key} className="oc-meter n t12">
                <span className="el k2" title={m.title}>
                  {m.title}
                </span>
                {m.percent === undefined ? <span /> : <Meter percent={m.percent} low={m.low} />}
                <b className="el" title={m.value}>
                  {m.value}
                </b>
                <span className="k3 el">{m.reset && resetTime(m.reset, settings.clock)}</span>
              </div>
            ))}
          </div>
        );
      })}
      {!agents.size && <div className="none">{text.unknownQuota}</div>}
    </>
  );
}
export function StatusBar({ version }: { version?: string }) {
  const route = useRoute();
  const { settings } = useSettings();
  const store = useStore();
  const error = useApp((s) => s.syncError);
  const task = useApp((s) => (route.page === "task" ? s.tasks.get(route.taskId) : undefined));
  const details = useApp((s) => route.page === "task" && s.detailErrors?.has(route.taskId));
  const partial = useApp((s) => s.missingLists);
  const agents = useApp((s) => s.agents);
  const { running, queued } = counts(useApp((s) => s.tasks));
  const [anchor, setAnchor] = useState<Anchor>();
  const label = settings.quotaDisplay === "left" ? text.quota : text.usedQuota;
  const known = [...agents]
    .flatMap(([id, { quota }]) => {
      const first = meters(quota, settings.quotaDisplay)[0];
      return first && first.value !== text.unknown ? [{ id, ...first }] : [];
    })
    .slice(0, 2);
  return (
    <footer className="sb">
      <Suspense fallback={null}>
        <ProjectDialogs />
        {task && <GitFooter task={task} key={task.taskId} bar />}
      </Suspense>
      {error || details ? (
        <button
          className="g rd"
          type="button"
          onClick={() =>
            void (details && !error && route.page === "task"
              ? store.open(route.taskId)
              : store.refresh())
          }
        >
          <Icon name="reload" size="s" />
          {error ? text.offline : text.detailFailed}
        </button>
      ) : partial ? (
        <span className="rd el">{text.missingLists}</span>
      ) : (
        route.page === "task" && <Backup id={route.taskId} />
      )}
      <span className="sp" />
      {route.page === "welcome" ? (
        <span className="k2 n">{version}</span>
      ) : (
        <>
          {route.page !== "board" && <span className="n">{text.working(running, queued)}</span>}
          <button
            type="button"
            className="g"
            aria-label={label}
            aria-expanded={!!anchor}
            onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
          >
            {known.length
              ? known.map((m) => (
                  <span className="g n oc-mini" key={m.id}>
                    <span className="el">{agentName(m.id).split(" ")[0]}</span>
                    {m.percent !== undefined && (
                      <Meter percent={m.percent} low={m.low} width={52} />
                    )}
                    {m.value}
                  </span>
                ))
              : text.unknownQuota}
          </button>
          {anchor && (
            <Popover
              width={330}
              label={label}
              anchor={anchor}
              align="end"
              onClose={() => setAnchor(undefined)}
            >
              <QuotaList />
            </Popover>
          )}
        </>
      )}
    </footer>
  );
}
