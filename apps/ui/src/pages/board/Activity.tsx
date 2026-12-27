import type { Entry, Task } from "@olivercode/contracts";
import { memo, type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import type { TaskDetail } from "../../app/store.ts";
import { clock as timeOf } from "../../app/time.ts";
import { DiffView } from "../../diff/DiffView.tsx";
import { Icon, LineCount } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { ApprovalDetails } from "./Approval.tsx";
import { type PendingEntry, visibleText } from "./model.ts";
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
  tone,
  style,
  tail,
}: {
  time?: string;
  icon: IconName;
  label: string;
  tone?: string;
  style?: string;
  tail?: ReactNode;
}) {
  return (
    <div className="board-log-row">
      <span className="k3 m">{time}</span>
      <span className={tone ?? "k3"}>
        <Icon name={icon} size="s" />
      </span>
      <span className={cx("el", style)} title={label}>
        {label}
      </span>
      <span className="k3 n">{tail}</span>
    </div>
  );
}

const RecordRow = memo(function RecordRow({
  entry: e,
  clock,
}: {
  entry: Entry;
  clock: "12" | "24";
}) {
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
      const { label, icon, change, elapsed } = stepOf(e);
      const live = writing(e);
      const bad = e.status === "failed" || e.status === "cancelled";
      return (
        <Row
          time={time}
          icon={icon}
          label={label}
          tone={bad ? "rd" : live ? "bl" : e.toolKind === "web" ? "gr" : "k3"}
          style={bad ? "rd" : live ? "b" : undefined}
          tail={change ? <LineCount {...change} /> : elapsed}
        />
      );
    }
    case "file":
      return <Row time={time} icon="file" label={t.fileChanged(visibleText(e.path))} />;
    case "divider":
      return <Row time={time} icon="list" label={t.divider[e.divider]} />;
    case "approval":
      return <Row time={time} icon="shield" label={e.approval.title} />;
    case "question":
      return <Row time={time} icon="msg" label={e.question.message} />;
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
  const tail = logEntries(entries, entry);
  const live = task.state === "running" && !progress ? writing(tail.at(-1)) : undefined;
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !content.current) return;
    // The worker may deliver its highlighted lines after the entry has rendered.
    const observer = new ResizeObserver(() => {
      if (follow.current === null) return;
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
          <RecordRow key={e.entryId} entry={e} clock={clock} />
        ))}
        {progress && (
          <Row
            icon="undo"
            tone="bl"
            style="b"
            label={t.backup}
            tail={t.fileCount(progress.files)}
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
        ) : !progress && task.state === "running" ? (
          <Row icon="clock" tone="bl" style="k2" label={task.progress?.label || t.thinking} />
        ) : null}
        {!tail.length && !entry && !progress && task.state !== "running" && (
          <span className="k3">{t.noEntries}</span>
        )}
      </section>
    </div>
  );
}
