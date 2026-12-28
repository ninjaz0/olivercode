import type { ScheduleRun } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { Button, Done, Failed, Icon, Spinner, Waiting } from "../../kit/basic.tsx";
import { dateLabel, historyDate, label } from "./model.ts";
import { duration, historyLine, states, text } from "./text.ts";

export type Time = { now: number; clock: Intl.DateTimeFormat };

function Indicator({ state }: { state: ScheduleRun["state"] }) {
  if (state === "done") return <Done />;
  if (state === "failed") return <Failed />;
  if (state === "waiting") return <Waiting />;
  if (state === "running") return <Spinner />;
  return <Icon name="clock" size="s" />;
}

export function Result({
  run,
  now,
  clock,
  expanded,
  toggle,
}: Time & {
  run: ScheduleRun;
  expanded: boolean;
  toggle: () => void;
}) {
  const at = run.endedAt ?? run.startedAt ?? run.dueAt;
  return (
    <button
      type="button"
      className="f n auto-result"
      aria-expanded={expanded}
      title={text.history}
      aria-label={`${text.history} · ${dateLabel(at, now, clock)} · ${states[run.state]}`}
      onClick={toggle}
    >
      <Indicator state={run.state} />
      <span>{run.state === "done" ? dateLabel(at, now, clock, "last") : states[run.state]}</span>
      <span className="ar k3">
        <Icon name="cr" size="xs" />
      </span>
    </button>
  );
}

function HistoryRow({ run, now, clock }: Time & { run: ScheduleRun }) {
  const { taskId, entryId, state } = run;
  const exists = useApp((s) => !!taskId && s.tasks.has(taskId));
  const skipped = state === "missed" || state === "skipped";
  const canOpen =
    taskId &&
    exists &&
    !skipped &&
    (run.startedAt !== undefined ||
      run.reason?.startsWith("queue_") ||
      run.reason === "enqueued") &&
    run.reason !== "confirming";
  const at = run.startedAt ?? run.dueAt;
  const when = historyDate(at, now, clock);
  const line = label(historyLine(run));
  const elapsed = duration(run);
  const deleted = taskId && !exists && entryId;
  return (
    <button
      type="button"
      className="fr"
      disabled={!canOpen}
      title={deleted ? text.deletedTask : line}
      aria-label={[`${when} ${states[state]}`, line, elapsed, deleted && text.deletedTask]
        .filter(Boolean)
        .join(" · ")}
      onClick={() => {
        if (canOpen) go({ page: "task", taskId, entryId });
      }}
    >
      <time className="n k2" dateTime={new Date(at).toISOString()}>
        {when}
      </time>
      <Indicator state={state} />
      <span className={`el ${state === "waiting" ? "am" : skipped ? "k3" : ""}`}>
        <bdi>{line}</bdi>
      </span>
      <span className="sp" />
      <span className="k3 n t12">{elapsed}</span>
      {canOpen && (
        <span className="k3">
          <Icon name="cr" size="xs" />
        </span>
      )}
    </button>
  );
}

const pageSize = 10;
export function History({ scheduleId, now, clock }: Time & { scheduleId: string }) {
  const { schedules } = useClient();
  const [query, setQuery] = useState({ limit: pageSize });
  const { limit } = query;
  const [runs, setRuns] = useState<ScheduleRun[]>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    let version = 0;
    const read = () => {
      const id = ++version;
      setLoading(true);
      setError(false);
      void schedules.runs({ scheduleId, limit: Math.min(query.limit + 1, 200) }).then(
        ({ runs }) => {
          if (!live || id !== version) return;
          setRuns(runs);
          setLoading(false);
        },
        () => {
          if (!live || id !== version) return;
          setError(true);
          setLoading(false);
        },
      );
    };
    const off = schedules.subscribe((event) => {
      // One wake can add several missed times but emit only the newest.
      if (event.type === "run" && event.run.scheduleId === scheduleId) read();
    });
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      off();
      window.removeEventListener("focus", read);
    };
  }, [schedules, scheduleId, query]);
  return (
    <tr className="auto-history">
      <td colSpan={5}>
        <section className="jr" aria-label={text.history} aria-busy={loading}>
          {runs?.slice(0, limit).map((run) => (
            <HistoryRow key={run.runId} run={run} now={now} clock={clock} />
          ))}
          {error ? (
            <div className="f auto-history-foot">
              <span role="alert">{text.historyFailure}</span>
              <Button size="sm" onClick={() => setQuery({ limit })}>
                {text.retry}
              </Button>
            </div>
          ) : !runs ? (
            <div className="f auto-history-foot">
              <Spinner />
              {text.loading}
            </div>
          ) : !runs.length ? (
            <div className="auto-history-foot">{text.never}</div>
          ) : (
            runs.length > limit && (
              <div className="auto-history-foot">
                <Button
                  size="sm"
                  disabled={loading}
                  onClick={() => setQuery({ limit: limit + pageSize })}
                >
                  {loading ? <Spinner /> : text.moreRuns}
                </Button>
              </div>
            )
          )}
        </section>
      </td>
    </tr>
  );
}
