import type { Entry, Task } from "@olivercode/contracts";
import { memo, type RefObject, useLayoutEffect, useRef } from "react";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { clock as timeOf } from "../../app/shared.tsx";
import type { TaskDetail } from "../../app/store.ts";
import { Icon } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { ApprovalDetails } from "./Approval.tsx";
import { codeTail, type PendingEntry, visibleText } from "./model.ts";
import { t } from "./text.ts";

function Row({
  time,
  icon,
  label,
  style,
  tail,
}: {
  time?: string;
  icon: IconName;
  label: string;
  style?: string;
  tail?: string;
}) {
  return (
    <div className="board-log-row">
      <span className="k3 m">{time}</span>
      <span className={style ?? "k3"}>
        <Icon name={icon} size="s" />
      </span>
      <span className={cx("el", style)} title={label}>
        {label}
      </span>
      <span className="k2 n">{tail}</span>
    </div>
  );
}

function LiveCode({ text }: { text: string }) {
  const tail = codeTail(text);
  if (!tail) return null;
  // Counting line numbers in a whole large file on every keystroke is unnecessary.
  const lines = tail.split("\n");
  const end =
    text.length <= 4096 ? text.replace(/(?:\r\n?|\n)$/, "").split(/\r\n?|\n/).length : undefined;
  const rows = lines.map((line, index) => ({
    line,
    number: end === undefined ? null : end - lines.length + index + 1,
    id: lines.length - index,
  }));
  return (
    <section className="board-code m">
      <code dir="ltr">
        {rows.map((row) => (
          <span key={row.id}>
            <span className="n k2 board-line-number" aria-hidden="true">
              {row.number}
            </span>
            <span>{row.line}</span>
          </span>
        ))}
      </code>
    </section>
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
      return (
        <Row
          time={time}
          icon={user ? "up" : "msg"}
          label={e.text.slice(0, 512)}
          style={user ? "k2" : "bl"}
        />
      );
    }
    case "tool": {
      const writing = e.diffs.length > 0;
      const live = e.status === "in_progress" || e.status === "pending";
      const bad = e.status === "failed" || e.status === "cancelled";
      const paths = new Set([...e.paths, ...e.diffs.map((d) => d.path)]);
      const currentPath = e.diffs.at(-1)?.path;
      if (currentPath && !bad) paths.delete(currentPath);
      const duration =
        e.endedAt && e.startedAt
          ? t.seconds(((e.endedAt - e.startedAt) / 1000).toFixed(1))
          : undefined;
      const label =
        writing && !bad ? `${live ? t.writing : t.wrote} ${currentPath ?? ""}` : e.title;
      return (
        <>
          <Row
            time={time}
            icon={writing ? "pen" : e.command ? "term" : "file"}
            label={label}
            style={bad ? "rd" : live ? "bl b" : undefined}
            tail={bad ? (e.status === "failed" ? t.failed : t.stopped) : duration}
          />
          {[...paths].map((p) =>
            p === label ? null : <Row key={p} icon="file" label={visibleText(p)} />,
          )}
          {e.command && (
            <pre dir="ltr" className="m">
              {visibleText(e.command)}
            </pre>
          )}
          {live &&
            e.diffs.map((d, i) => (
              <LiveCode key={JSON.stringify([d.path, i + 1])} text={d.newText} />
            ))}
        </>
      );
    }
    case "file":
      return <Row time={time} icon="file" label={e.path} />;
    case "plan":
      return e.removed ? null : (
        <Row
          time={time}
          icon="list"
          style="am"
          label={
            e.steps.find((step) => step.status === "in_progress")?.content ?? e.markdown ?? t.step
          }
        />
      );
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
    settings: { clock, wrapCode },
  } = useSettings();
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { entries, progress } = detail;
  // Only the tail is a live monitor. The full conversation lives on the task page.
  const tail = entries.slice(-80);
  const end = tail.findLast((e) => e.kind !== "usage");
  const first = entries[0];
  useLayoutEffect(() => {
    const el = log.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  });
  return (
    <div
      className={cx("log", wrapCode && "board-wrap", clock === "12" && "board-clock12")}
      ref={log}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
    >
      {entries.length > tail.length && (
        <button
          type="button"
          className="bl"
          onClick={() => go({ page: "task", taskId: task.taskId })}
        >
          {t.previous}
        </button>
      )}
      {tail.map((e) =>
        e === entry ||
        (e === first && e.kind === "message" && e.role === "user" && entries.length > 1) ? null : (
          <RecordRow key={e.entryId} entry={e} clock={clock} />
        ),
      )}
      {progress && (
        <Row icon="undo" style="bl" label={t.backup} tail={t.fileCount(progress.files)} />
      )}
      {entry?.kind === "approval" && (
        <ApprovalDetails approval={entry.approval} cwd={task.workDir} box={box} />
      )}
      {entry?.kind === "question" && <Row icon="msg" style="am b" label={entry.question.message} />}
      {!progress &&
        task.state === "running" &&
        !(end?.kind === "tool" && end.diffs.length > 0 && end.status === "in_progress") && (
          <Row icon="clock" style="k2" label={task.progress?.label || t.thinking} />
        )}
      {!entries.length && !progress && task.state !== "running" && (
        <span className="k3">{t.noEntries}</span>
      )}
    </div>
  );
}
