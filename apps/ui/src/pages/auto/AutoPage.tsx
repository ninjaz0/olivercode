import type { AppClient, Schedule } from "@olivercode/contracts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { folderName } from "../../app/list.ts";
import { go, type Route, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Avatar, agentIcon, agentName, useOperation, useSave } from "../../app/shared.tsx";
import { Button, Empty, Icon, IconButton, Spinner, Toggle } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { type Editing, Editor } from "./Editor.tsx";
import { AutoTabs } from "./flows/Common.tsx";
import { FlowPage } from "./flows/Page.tsx";
import { History, Result, type Time } from "./History.tsx";
import { dateLabel, historyFor, label, when } from "./model.ts";
import { useScheduleNoticeSnapshot } from "./notices.ts";
import { errorLabel, modes, problems, reasonLabel, text } from "./text.ts";
import "./auto.css";

type Change = Parameters<Parameters<AppClient["schedules"]["subscribe"]>[0]>[0];
function update(rows: Schedule[], event: Change) {
  if (event.type === "run") return rows;
  if (event.type === "removed") return rows.filter((job) => job.scheduleId !== event.scheduleId);
  const index = rows.findIndex((job) => job.scheduleId === event.schedule.scheduleId);
  return index === -1 ? [event.schedule, ...rows] : rows.with(index, event.schedule);
}
function useSchedules() {
  const { schedules } = useClient();
  const notify = useScheduleNoticeSnapshot();
  const [rows, setRows] = useState<Schedule[]>();
  const [error, setError] = useState(false);
  const [damaged, setDamaged] = useState(0);
  const [reload, retry] = useState(0);
  useEffect(() => {
    if (reload) setError(false);
    let live = true;
    let buffer: Change[] | undefined = [];
    const off = schedules.subscribe((event) => {
      if (event.type === "run") return;
      if (buffer) buffer.push(event);
      else setRows((prev) => prev && update(prev, event));
    });
    const load = () => {
      buffer = [];
      void schedules.list({}).then(
        (result) => {
          if (!live) return;
          const snapshot = (buffer ?? []).reduce(update, result.schedules);
          notify(snapshot);
          setRows(snapshot);
          buffer = undefined;
          setDamaged(result.damaged ?? 0);
          setError(false);
        },
        () => {
          if (!live) return;
          buffer = undefined;
          setError(true);
        },
      );
    };
    const focus = () => {
      if (!buffer) load();
    };
    load();
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      off();
      window.removeEventListener("focus", focus);
    };
  }, [schedules, reload, notify]);
  return { rows, error, damaged, retry: () => retry((n) => n + 1) };
}

function Startup() {
  const { settings } = useSettings();
  const { busy, run } = useOperation();
  const save = useSave();
  const toast = useToast();
  if (settings.launchAtLogin && !busy) return null;
  return (
    <div className="ln">
      <Icon name="clock" />
      <span>{text.openHint}</span>
      <span className="sp" />
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            if (await save({ launchAtLogin: true })) toast(text.launched);
          })
        }
      >
        {busy && <Spinner />}
        {text.launch}
      </Button>
    </div>
  );
}

const Row = memo(function Row({
  job,
  edit,
  expanded,
  toggle,
  now,
  clock,
}: Time & {
  job: Schedule;
  edit: (job: Schedule) => void;
  expanded: boolean;
  toggle: (id: string) => void;
}) {
  const { schedules } = useClient();
  const toast = useToast();
  const { busy, run } = useOperation();
  const { scheduleId, projectDir, lastRun, enabled, problem } = job;
  const title = label(job.title);
  const folder = label(folderName(projectDir));
  const cadence = when(job.cadence, now, clock);
  const next =
    enabled && job.nextAt !== undefined
      ? dateLabel(job.nextAt, now, clock)
      : job.cadence.kind === "once" &&
          (job.cadence.at <= now || (!lastRun?.manual && lastRun?.dueAt === job.cadence.at))
        ? text.finished
        : text.off;
  const detail = problem
    ? problems[problem]
    : lastRun?.state === "failed" && !Object.hasOwn(problems, lastRun.reason ?? "")
      ? reasonLabel(lastRun)
      : undefined;
  function start() {
    void run(async () => {
      const result = await schedules.runNow({ scheduleId });
      const taskId = result.taskId;
      if (result.state === "failed" || result.state === "skipped") {
        if (!problem && result.reason && Object.hasOwn(problems, result.reason)) return;
        toast(reasonLabel(result) ?? text.failed);
      } else
        toast({
          text: reasonLabel(result) ?? text.start,
          action: taskId
            ? { label: text.view, run: () => go({ page: "task", taskId }) }
            : undefined,
        });
    }, text.failed);
  }
  return (
    <>
      <tr className={enabled ? undefined : "k3"} aria-busy={busy}>
        <td>
          <div className="f auto-job">
            <Avatar icon={agentIcon(job.agentId)} label={label(agentName(job.agentId))} />
            <span className="el">
              <b className="el" title={title}>
                <bdi>{title}</bdi>
              </b>
              <small className="k3 t12 el" title={label(projectDir)}>
                <bdi>{folder}</bdi>，{modes[job.mode]}
              </small>
              {detail && <small className="rd t12">{detail}</small>}
            </span>
          </div>
        </td>
        <td className="n">{cadence}</td>
        <td className="n">{next}</td>
        <td>
          {lastRun ? (
            <Result
              run={lastRun}
              now={now}
              clock={clock}
              expanded={expanded}
              toggle={() => toggle(scheduleId)}
            />
          ) : (
            <span className="k3">{text.never}</span>
          )}
        </td>
        <td>
          <fieldset disabled={busy} className="f auto-actions" aria-label={title}>
            <Button size="sm" aria-label={text.now} onClick={start}>
              {busy ? <Spinner /> : text.now}
            </Button>
            <IconButton icon="pen" label={text.change} size="sm" onClick={() => edit(job)} />
            <Toggle
              checked={enabled}
              label={text.enable}
              onChange={(value) =>
                void run(async () => {
                  try {
                    await schedules.setEnabled({ scheduleId, enabled: value });
                  } catch (e) {
                    toast(errorLabel(e, text.saveFailure));
                  }
                })
              }
            />
          </fieldset>
        </td>
      </tr>
      {expanded && lastRun && <History scheduleId={scheduleId} now={now} clock={clock} />}
    </>
  );
});

function editJob(job: Schedule): Editing {
  return { job, toolId: job.work.kind === "tool" ? job.work.toolId : undefined };
}
export default function AutoPage() {
  const route = useRoute();
  return route.page === "auto" && route.flows ? <FlowPage route={route} /> : <SchedulePage />;
}
function SchedulePage() {
  const { schedules } = useClient();
  const { settings } = useSettings();
  const { rows, error, damaged, retry } = useSchedules();
  const toast = useToast();
  const { run } = useOperation();
  const route = useRoute();
  const [expanded, setExpanded] = useState(() => historyFor(route));
  const toggle = useCallback(
    (id: string) => setExpanded((prev) => (prev === id ? undefined : id)),
    [],
  );
  const opened = useRef<Route>(undefined);
  const [editing, setEditing] = useState<Editing>();
  const edit = useCallback((job: Schedule) => setEditing(editJob(job)), []);
  const close = useCallback(() => setEditing(undefined), []);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: settings.clock === "12",
        timeZone: zone,
      }),
    [settings.clock, zone],
  );
  useLayoutEffect(() => {
    if (route.page !== "auto" || !rows || opened.current === route) return;
    opened.current = route;
    if (route.editId) {
      const found = rows.find((job) => job.scheduleId === route.editId);
      if (found) edit(found);
      else toast(text.noJob);
    } else if (route.toolId) setEditing({ route, toolId: route.toolId });
  }, [route, rows, edit, toast]);
  function removed(undo: { undoId: string }) {
    toast({
      text: text.removed,
      action: {
        label: text.undo,
        run: () =>
          void run(async () => {
            await schedules.restore(undo);
            toast(text.restored);
          }),
      },
    });
  }
  return (
    <main className="mid pn auto-page">
      <div className="ph">
        <AutoTabs />
        {rows && !error && <span className="k3 n">{rows.length}</span>}
        <span className="sp" />
        <Button kind="primary" size="sm" disabled={!rows || error} onClick={() => setEditing({})}>
          <Icon name="plus" size="xs" />
          {text.add}
        </Button>
      </div>
      <div className="pb">
        {!error && rows?.some((job) => job.enabled) && <Startup />}
        {damaged > 0 && (
          <p role="alert" className="rd">
            {text.damaged(damaged)}
          </p>
        )}
        {error ? (
          <Empty>
            <p role="alert">{text.loadFailure}</p>
            <Button onClick={retry}>{text.retry}</Button>
          </Empty>
        ) : !rows ? (
          <Empty>
            <Spinner /> {text.loading}
          </Empty>
        ) : !rows.length ? (
          <Empty>{text.empty}</Empty>
        ) : (
          <div className="gp">
            <table className="tb" aria-label={text.title}>
              <thead>
                <tr>
                  <th scope="col">{text.what}</th>
                  <th scope="col">{text.when}</th>
                  <th scope="col">{text.next}</th>
                  <th scope="col">{text.last}</th>
                  <th scope="col" aria-label={text.action} />
                </tr>
              </thead>
              <tbody>
                {rows.map((job) => (
                  <Row
                    key={job.scheduleId}
                    job={job}
                    now={now}
                    clock={clock}
                    edit={edit}
                    expanded={expanded === job.scheduleId}
                    toggle={toggle}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {editing && (
        <Editor editing={editing} now={now} clock={clock} close={close} removed={removed} />
      )}
    </main>
  );
}
