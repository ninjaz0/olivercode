import type { Change, Skip, Step, Task, Turn } from "@olivercode/contracts";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useClient } from "../../app/client.tsx";
import { OrderedCards } from "../../app/organize/Behavior.tsx";
import { o } from "../../app/organize/text.ts";
import type { Panel } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { isBusy, isWaiting } from "../../app/status.ts";
import { useApp } from "../../app/store.ts";
import { words } from "../../composer/text.ts";
import {
  Button,
  Done,
  Empty,
  Failed,
  Icon,
  IconButton,
  LineCount,
  Spinner,
  Waiting,
} from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { useToast } from "../../kit/overlay.tsx";
import { usePanelWidth } from "../../theme/width.ts";
import { useConnected } from "../issues/shared.tsx";
import { issueText } from "../issues/text.ts";
import { useLinks } from "../pr/shared.tsx";
import { TaskFooter as GitFooter } from "../pr/TaskActions.tsx";
import { t as pr } from "../pr/text.ts";
import { TaskPanel } from "../pr/Watch.tsx";
import { CopyControl } from "./CopyActions.tsx";
import { Helpers, HelpersPanel, useHasHelpers } from "./Helpers/index.tsx";
import { h } from "./Helpers/text.ts";
import { MiniTerminal, openPanel, PanelBody } from "./integrations.tsx";
import { PathLabel } from "./PathLabel.tsx";
import { displayPath, relativeLabel } from "./path.ts";
import { SidePanel } from "./SidePanel.tsx";
import { visible } from "./schema.ts";
import { workspaceReady } from "./side.ts";
import {
  changeNames,
  duration,
  elapsedClock,
  skipNames,
  stepDuration,
  stepNames,
  t,
} from "./text.ts";
import { liveChanges } from "./timeline.ts";
import "./overview.css";

function Time({ turn }: { turn: Turn }) {
  const endedAt = turn.agentEndedAt ?? turn.endedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (endedAt != null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [endedAt]);
  if (turn.state === "queued") return null;
  const elapsed = (endedAt ?? now) - turn.startedAt;
  return (
    <span className="n k3 oc-duration" title={t.elapsed}>
      {endedAt != null ? duration(elapsed) : elapsedClock(elapsed)}
    </span>
  );
}
function StepRow({ step, task }: { step: Step; task: Task }) {
  const active = step.status === "in_progress";
  const time = stepDuration(step);
  const running = task.state === "running" && !task.recording;
  const waiting = isWaiting(task);
  return (
    <div className="f">
      {step.status === "completed" ? (
        <Done />
      ) : active && running ? (
        <Spinner />
      ) : active && waiting ? (
        <Waiting />
      ) : active && task.state === "failed" ? (
        <Failed />
      ) : (
        <span className="td" />
      )}
      <span
        title={step.content}
        className={cx("el", active ? "b" : step.status === "completed" ? "k2" : "k3")}
      >
        {relativeLabel(task.workDir, step.content)}
      </span>
      <span className="sp" />
      <span className={cx("k3 n t12", !active && !time && "oc-sr")}>
        {active
          ? running
            ? t.running
            : waiting
              ? t.waiting
              : t.idle
          : (time ?? stepNames[step.status])}
      </span>
    </div>
  );
}
export function Tally({ change: c }: { change: Change }) {
  const a = c.additions ?? 0,
    d = c.deletions ?? 0;
  const green = a ? Math.min(d ? 4 : 5, Math.max(1, Math.round((5 * a) / (a + d)))) : 0;
  const blocks = Math.min(5, a + d);
  if (!blocks)
    return (
      <span
        className={cx("tag", { deleted: "D", added: "A", renamed: "R", modified: "M" }[c.kind])}
      >
        {changeNames[c.kind]}
      </span>
    );
  return (
    <>
      <LineCount added={a} removed={d} />
      <span className="sq" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => (
          <b key={i} className={i > blocks ? "" : i <= Math.min(green, a) ? "a" : "d"} />
        ))}
      </span>
    </>
  );
}
export function useChanges(task: Task, turn?: Turn) {
  const { engine } = useClient();
  const { taskId, turnId } = task;
  const snapshot = !!turn?.after && !!turn.before;
  const entries = useApp((s) => (snapshot ? undefined : s.details.get(taskId)?.entries));
  const [value, setValue] = useState<{
    turnId: string;
    changes: Change[];
    skipped: Skip[];
    error: boolean;
  }>();
  const active = value?.turnId === turnId && snapshot ? value : undefined;
  useEffect(() => {
    if (!snapshot || active) return;
    let live = true;
    const key = { taskId, turnId };
    const failed = () => {
      if (live) setValue({ turnId, changes: [], skipped: [], error: true });
    };
    void engine.request({ type: "changes", ...key }).then((r) => {
      if (!live) return;
      if (r.type === "changes")
        setValue({ turnId, changes: r.changes, skipped: r.skipped, error: false });
      else failed();
    }, failed);
    return () => {
      live = false;
    };
  }, [engine, snapshot, taskId, turnId, active]);
  const changes = active?.changes ?? (entries ? liveChanges(entries, turnId, task.workDir) : []);
  const skipped = active?.skipped.length ? active.skipped : (turn?.skipped ?? []);
  return {
    changes,
    skipped,
    error: !!active?.error,
    loading: snapshot && !active,
    retry: () => {
      setValue(undefined);
    },
  };
}
type Summary = ReturnType<typeof useChanges>;
function Overview({ task, turn, summary }: { task: Task; turn?: Turn; summary: Summary }) {
  const steps = turn?.steps ?? [];
  const current = steps.findIndex((s) => s.status === "in_progress");
  const step = current < 0 ? steps.filter((s) => s.status === "completed").length : current + 1;
  const { changes, skipped, loading, error, retry } = summary;
  const active = changes.filter((c) => !turn?.undonePaths.includes(c.path));
  const count = task.summary?.files ?? active.length;
  const line = (key: "additions" | "deletions") =>
    active.reduce((n, file) => n + (file[key] ?? 0), 0);
  const open = (path?: string) => openPanel(task.taskId, "changes", path);
  const trackers = useConnected();
  return (
    <OrderedCards>
      {(steps.length > 0 || isBusy(task)) && (
        <section className="pn oc-steps">
          <div className="ph">
            <b>{t.steps}</b>
            {!!steps.length && (
              <span className="k3 n">
                {step} / {steps.length}
              </span>
            )}
            <span className="sp" />
            {turn && <Time turn={turn} />}
          </div>
          {steps.length ? (
            <div className="ps">
              {steps.map((s, i) => (
                <StepRow step={s} task={task} key={JSON.stringify([s.content, i + 1])} />
              ))}
            </div>
          ) : (
            <Empty>{task.state === "queued" ? t.notStarted : t.noSteps}</Empty>
          )}
        </section>
      )}
      <section className="pn oc-changes">
        <div className="ph">
          <b>{t.changes}</b>
          {trackers && (
            <IconButton
              size="sm"
              icon="link"
              label={issueText.linked}
              onClick={() => openPanel(task.taskId, "issues")}
            />
          )}
          {count > 0 && (
            <>
              <span className="k3 n">{t.filesCount(count)}</span>
              <LineCount
                added={task.summary?.additions ?? line("additions")}
                removed={task.summary?.deletions ?? line("deletions")}
              />
            </>
          )}
          <span className="sp" />
          {(count > 0 || !!changes.length || !!skipped.length) && (
            <Button size="sm" onClick={() => open()}>
              {t.view}
            </Button>
          )}
        </div>
        {loading ? (
          <Empty>{t.loadChanges}</Empty>
        ) : error ? (
          <Empty>
            {t.failedChanges}{" "}
            <Button size="sm" onClick={retry}>
              {t.retry}
            </Button>
          </Empty>
        ) : !changes.length && !skipped.length ? (
          <Empty>{t.noChanges}</Empty>
        ) : (
          <div className="oc-change-list">
            {changes.slice(0, 6).map((c) => (
              <button
                type="button"
                key={c.path}
                title={visible(displayPath(task.workDir, c.path))}
                className={cx("fr", turn?.undonePaths.includes(c.path) && "u")}
                onClick={() => open(c.path)}
              >
                <span className="k3">
                  <Icon name="file" size="s" />
                </span>
                <PathLabel path={c.path} cwd={task.workDir} />
                <span className="sp" />
                <Tally change={c} />
              </button>
            ))}
            {count > 6 && (
              <button type="button" className="fr bl" onClick={() => open()}>
                {t.moreFiles(count - 6)}
              </button>
            )}
            {!!skipped.length && (
              <div className="oc-skipped">
                <b>{t.skipped}</b>
                {skipped.map((s) => (
                  <div key={s.path}>
                    <PathLabel path={s.path} cwd={task.workDir} /> · {skipNames[s.reason]}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <CopyControl task={task} where="foot" />
        <GitFooter
          task={task}
          key={task.taskId}
          showChanges={count || changes.length || skipped.length ? undefined : () => open()}
        />
      </section>
      <Helpers task={task} />
      <MiniTerminal task={task} />
    </OrderedCards>
  );
}
const labels: Record<Panel, string> = {
  changes: t.changes,
  web: t.preview,
  devices: o.devices,
  files: t.files,
  terminal: t.terminal,
  side: t.side,
  helpers: h.helpers,
  pr: pr.title,
  issues: issueText.linked,
};
export function Detail({
  task,
  panel,
  path,
  count,
}: {
  task: Task;
  panel: Panel;
  path?: string;
  count: number;
}) {
  const helpers = useHasHelpers(task);
  const { settings } = useSettings();
  const hidden = settings.organizer?.hiddenPanels ?? [];
  const [reveal, show] = useState(false);
  const [phone, float] = useState<{ taskId: string; path?: string }>();
  const floating = phone?.taskId === task.taskId && panel !== "devices";
  useLayoutEffect(() => {
    if (panel === "devices" || phone?.taskId !== task.taskId) float(undefined);
  }, [panel, phone, task.taskId]);
  const pulls = useLinks().some((l) => l.taskId === task.taskId);
  const trackers = useConnected();
  const side =
    useApp((s) => s.agents.get(task.agentId)?.status.capabilities.readOnly) &&
    workspaceReady(task) &&
    task.box !== "archived";
  return (
    <section className="pn oc-detail">
      <div className="ph">
        <div className="tabs">
          {(Object.keys(labels) as Panel[])
            .filter((value) => reveal || value === panel || !hidden.includes(value))
            .filter((value) => value !== "devices" || settings.devices.enabled)
            .filter((value) => value !== "helpers" || helpers)
            .filter((value) => value !== "side" || side)
            .filter((value) => value !== "pr" || pulls || panel === "pr")
            .filter((value) => value !== "issues" || trackers || panel === "issues")
            .map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={value === panel}
                onClick={() => {
                  if (value !== panel) openPanel(task.taskId, value);
                }}
              >
                {labels[value]}
                {value === "changes" && count > 0 && <span className="k3 n">{count}</span>}
              </button>
            ))}
        </div>
        <span className="sp" />
        {!!hidden.length && (
          <IconButton
            icon="more"
            label={o.reveal}
            aria-pressed={reveal}
            onClick={() => show(!reveal)}
          />
        )}
        <IconButton icon="x" label={t.collapse} onClick={() => openPanel(task.taskId)} />
      </div>
      {(panel === "devices" || floating) && (
        <PanelBody
          task={task}
          panel="devices"
          path={floating ? phone.path : path}
          floating={floating}
          onFloat={(action) => {
            if (action === "float") {
              float({ taskId: task.taskId, path });
              openPanel(task.taskId, "changes");
            } else if (action === "dock") openPanel(task.taskId, "devices", phone?.path);
            else float(undefined);
          }}
        />
      )}
      {panel === "devices" ? null : panel === "pr" ? (
        <TaskPanel task={task} />
      ) : panel === "helpers" ? (
        <HelpersPanel task={task} path={path} />
      ) : panel === "side" ? (
        side ? (
          <SidePanel task={task} />
        ) : (
          <Empty>{words.unsupported}</Empty>
        )
      ) : (
        <PanelBody {...{ task, panel, path }} />
      )}
    </section>
  );
}
function Width({ detail }: { detail: boolean }) {
  const widths = usePanelWidth();
  const {
    settings: { sidebar },
    update,
  } = useSettings();
  const toast = useToast();
  const ref = useRef<HTMLButtonElement>(null);
  const [detailWidth, setDetailWidth] = useState<number>();
  const [localWidth, setLocalWidth] = useState<number>();
  const [preview, setPreview] = useState<number>();
  const [viewport, setViewport] = useState(window.innerWidth);
  const [side, setSide] = useState(0);
  useLayoutEffect(() => {
    const root = ref.current?.closest<HTMLElement>(".win");
    if (!root) return;
    const observe = () => {
      setViewport(root.clientWidth);
      setSide(
        root.classList.contains("noside") || window.innerWidth < 1260
          ? 0
          : parseFloat(getComputedStyle(root).getPropertyValue("--sw")) || 0,
      );
    };
    observe();
    const observer = new MutationObserver(observe);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", observe);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", observe);
    };
  }, []);
  const max = Math.min(detail ? 2000 : 460, viewport - side - 420);
  const min = Math.min(max, detail ? 480 : 300);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const width = clamp(
    preview ??
      (detail
        ? (detailWidth ?? widths.read(true) ?? (viewport - side) * (widths.wide ? 0.66 : 0.52))
        : (localWidth ?? widths.read(false) ?? sidebar.rightWidth ?? 372)),
  );
  useLayoutEffect(() => {
    const win = ref.current?.closest<HTMLElement>(".win");
    if (!win) return;
    win.style.setProperty("--oc-task-width", `${width}px`);
    return () => {
      win.style.removeProperty("--oc-task-width");
    };
  }, [width]);
  function change(w: number) {
    setPreview(undefined);
    if (widths.local) {
      try {
        widths.write(detail, clamp(w));
      } catch {
        toast(words.failedSettings);
      }
    }
    if (detail) setDetailWidth(clamp(w));
    else if (widths.local) setLocalWidth(clamp(w));
    else
      void update({ sidebar: { ...sidebar, rightWidth: clamp(w) } }).catch(() =>
        toast(words.failedSettings),
      );
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      setPreview(clamp(viewport - e.clientX - 12));
  }
  function key(e: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    change(
      e.key === "Home" ? min : e.key === "End" ? max : width + (e.key === "ArrowLeft" ? 16 : -16),
    );
  }
  return (
    <button
      ref={ref}
      type="button"
      className="grip oc-grip"
      aria-label={t.resize}
      title={t.resize}
      onPointerDown={(e) => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(viewport - e.clientX - 12);
      }}
      onLostPointerCapture={() => setPreview(undefined)}
      onKeyDown={key}
      onClick={(e) => {
        if (e.detail === 0) change(detail ? Math.round((viewport - side) * 0.52) : 372);
      }}
    />
  );
}
export function Right({
  task,
  turn,
  summary,
  panel,
  path,
}: {
  task: Task;
  turn?: Turn;
  summary: Summary;
  panel?: Panel;
  path?: string;
}) {
  return (
    <>
      <aside className="right oc-overview" aria-label={panel ? labels[panel] : t.overview}>
        {panel ? (
          <Detail
            panel={panel}
            task={task}
            path={path}
            count={task.summary?.files ?? summary.changes.length}
          />
        ) : (
          <Overview {...{ task, turn, summary }} />
        )}
      </aside>
      <Width detail={!!panel} />
    </>
  );
}
