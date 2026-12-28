import type { Task } from "@olivercode/contracts";
import { memo, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import type { TaskDetail } from "../../app/store.ts";
import { text as sharedText } from "../../app/text.ts";
import { clock as timeOf } from "../../app/time.ts";
import { DiffView } from "../../diff/DiffView.tsx";
import { Icon, LineCount } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { bytes } from "../settings/catalog.ts";
import { responseLabel } from "../task/label.ts";
import { PathLabel } from "../task/PathLabel.tsx";
import { relativeLabel } from "../task/path.ts";
import { ResponseDetails } from "../task/Requests.tsx";
import { atBottom, counts, type DisplayEntry } from "../task/timeline.ts";
import { ApprovalDetails } from "./Approval.tsx";
import type { PendingEntry } from "./model.ts";
import {
  followPosition,
  historyLimit,
  logEntries,
  messageLine,
  stepOf,
  tailLines,
  writing,
} from "./steps.ts";
import { t } from "./text.ts";

function Row({
  time,
  icon,
  label,
  title,
  tone,
  style,
  tail,
}: {
  time?: string;
  icon: IconName;
  label: ReactNode;
  title?: string;
  tone?: string;
  style?: string;
  tail?: ReactNode;
}) {
  return (
    <span className="board-log-row">
      <span className="k3 m">{time}</span>
      <span className={tone ?? "k3"}>
        <Icon name={icon} size="s" />
      </span>
      <span
        className={cx("el", style)}
        title={title ?? (typeof label === "string" ? label : undefined)}
      >
        {label}
      </span>
      <span className="k3 n">{tail}</span>
    </span>
  );
}

function caption(cwd: string, { label, path, title, verb }: ReturnType<typeof responseLabel>) {
  if (!path) return label;
  return (
    <span className="board-log-label">
      {verb} <PathLabel path={path} title={title} cwd={cwd} />
    </span>
  );
}

const RecordRow = memo(function RecordRow({
  entry: e,
  clock,
  cwd,
}: {
  entry: DisplayEntry;
  cwd: string;
  clock: "12" | "24" | "local";
}) {
  const [open, setOpen] = useState(false);
  const time = timeOf(e.at, clock);
  switch (e.kind) {
    case "message": {
      const user = e.role === "user" || e.role === "steering";
      const label = user ? e.text.slice(0, 512) : messageLine(e.text);
      return label ? (
        <Row
          time={time}
          icon={user ? "up" : "msg"}
          label={label}
          tone={user ? "k3" : "bl"}
          style={user ? "k2" : undefined}
        />
      ) : null;
    }
    case "tool": {
      const step = stepOf(e, cwd);
      const { icon, change, elapsed, title } = step;
      const live = writing(e);
      const bad = e.status === "failed" || e.status === "cancelled";
      return (
        <Row
          time={time}
          icon={icon}
          title={title}
          label={caption(cwd, step)}
          tone={bad ? "rd" : live ? "bl" : e.toolKind === "web" ? "gr" : "k3"}
          style={bad ? "rd" : live ? "b" : undefined}
          tail={change ? <LineCount {...change} /> : elapsed}
        />
      );
    }
    case "file":
      return (
        <Row
          time={time}
          icon="file"
          label={
            <span className="board-log-label">
              {t.fileChanged} <PathLabel path={e.path} cwd={cwd} />
            </span>
          }
        />
      );
    case "divider":
      return <Row time={time} icon="list" label={t.divider[e.divider]} />;
    case "approval":
    case "question": {
      const step = responseLabel(e, cwd);
      const { icon, title } = step;
      const tool = e.kind === "approval" ? e.tool : undefined;
      const change = tool && counts(tool);
      return (
        <>
          <button
            type="button"
            className="board-response"
            aria-expanded={open}
            title={title}
            onClick={() => setOpen(!open)}
          >
            <Row
              time={time}
              icon={icon}
              title={title}
              tone={tool?.status === "failed" ? "rd" : undefined}
              label={caption(cwd, step)}
              tail={
                <span className="f">
                  {change && <LineCount {...change} />}
                  <Icon name="cr" size="xs" />
                </span>
              }
            />
          </button>
          {open && (
            <div className="outp">
              <ResponseDetails entry={e} cwd={cwd} />
            </div>
          )}
        </>
      );
    }
    default:
      return null;
  }
});

export function Activity({
  task,
  detail,
  entry,
  box,
}: {
  task: Task;
  detail: TaskDetail;
  entry?: PendingEntry;
  box: RefObject<HTMLElement | null>;
}) {
  const {
    settings: { clock, wrapCode, diff },
  } = useSettings();
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  const follow = useRef<number | null>(0);
  const { entries, progress } = detail;
  const tail = logEntries(entries, entry, task.workDir);
  const copying =
    progress?.copying || (task.workspace.kind === "copy" && task.workspace.state === "preparing");
  const backingUp = !!progress || task.backingUp || task.recording || copying;
  const live = task.state === "running" && !backingUp ? writing(tail.at(-1)) : undefined;
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !content.current) return;
    // The worker may deliver its highlighted lines after the entry has rendered.
    const observer = new ResizeObserver(() => {
      if (follow.current === null && !atBottom(el)) return;
      el.scrollTop = el.scrollHeight;
      follow.current = el.scrollTop;
    });
    observer.observe(content.current);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className={cx("log", clock === "12" && "board-clock12")}
      ref={log}
      onClickCapture={(e) => {
        if (
          e.target instanceof Element &&
          e.target.closest('.board-response[aria-expanded="false"]')
        )
          follow.current = null;
      }}
      onScroll={(e) => {
        follow.current = followPosition(follow.current, e.currentTarget);
      }}
    >
      <section ref={content} aria-label={t.log}>
        {entries.length > historyLimit && (
          <button
            type="button"
            className="bl"
            onClick={() => go({ page: "task", taskId: task.taskId })}
          >
            {t.previous}
          </button>
        )}
        {tail.map((e) => (
          <RecordRow key={e.entryId} entry={e} clock={clock} cwd={task.workDir} />
        ))}
        {backingUp && (
          <Row
            icon={copying ? "copy" : "undo"}
            tone="bl"
            style="b"
            label={copying ? sharedText.copying : task.recording ? sharedText.recording : t.backup}
            tail={progress && `${t.fileCount(progress.files)} · ${bytes(progress.bytes)}`}
          />
        )}
        {entry?.kind === "approval" && (
          <ApprovalDetails approval={entry.approval} cwd={task.workDir} box={box} />
        )}
        {live ? (
          <section className="board-code code">
            <DiffView
              path={live.path}
              before={live.oldText ?? undefined}
              after={live.newText}
              tail={tailLines}
              layout="unified"
              ignoreWhitespace={diff.ignoreWhitespace}
              colorblind={diff.colors === "colorblind"}
              wrap={wrapCode}
            />
          </section>
        ) : !backingUp && task.state === "running" ? (
          <Row
            icon="clock"
            tone="bl"
            style="k2"
            label={relativeLabel(task.workDir, task.progress?.label || t.thinking)}
          />
        ) : null}
        {!tail.length && !entry && !backingUp && task.state !== "running" && (
          <span className="k3">{t.noEntries}</span>
        )}
      </section>
    </div>
  );
}
