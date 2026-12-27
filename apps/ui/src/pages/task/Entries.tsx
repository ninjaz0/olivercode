import type { SnapshotProgress, Task, Turn } from "@olivercode/contracts";
import { memo, useState } from "react";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useClient } from "../../app/client.tsx";
import type { Panel } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { DiffView } from "../../diff/DiffView.tsx";
import { Button, Done, Icon, IconButton, LineCount, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { useToast } from "../../kit/overlay.tsx";
import { openPanel } from "./integrations.tsx";
import { toolLabel } from "./label.ts";
import { Tally } from "./Overview.tsx";
import { Details } from "./Requests.tsx";
import { visible } from "./schema.ts";
import { duration, t } from "./text.ts";
import { edits, type Message, type Row, safeUrl, type Tool } from "./timeline.ts";

const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  const { shell } = useClient();
  const toast = useToast();
  return (
    <div className="say oc-say">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        urlTransform={(url) => safeUrl(url) ?? ""}
        components={{
          a: ({ href, children }) => {
            const url = href && safeUrl(href);
            return url ? (
              <button
                className="bl oc-link"
                type="button"
                title={url}
                onClick={() => void shell.openUrl({ url }).catch(() => toast(t.openFailed))}
              >
                {children}
              </button>
            ) : (
              children
            );
          },
          img: ({ alt }) => <>{alt}</>,
          code: ({ children }) => <code className="m">{children}</code>,
          h1: ({ children }) => <h3>{children}</h3>,
          h2: ({ children }) => <h3>{children}</h3>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
export function useCopy() {
  const toast = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t.copied);
    } catch {
      toast(t.copyFailed);
    }
  };
}
export interface EntryActions {
  open: (panel: Panel, path: string) => void;
  rewind: (message: Message) => void;
}
function Prompt({ entry, actions }: { entry: Message; actions: EntryActions }) {
  const copy = useCopy();
  const attachments = entry.attachments?.map((file, i) => ({ file, key: `${entry.entryId}-${i}` }));
  return (
    <div className="me">
      <div>
        {entry.text}
        {!!attachments?.length && (
          <span className="oc-attachments">
            {attachments.map(({ file, key }) =>
              file.type === "file" ? (
                <button
                  type="button"
                  className="f"
                  key={key}
                  onClick={() => actions.open("files", file.path)}
                >
                  <Icon name="file" size="s" />
                  <bdi>{visible(file.path)}</bdi>
                </button>
              ) : (
                <span className="f" key={key}>
                  <Icon name="img" size="s" />
                  {t.picture}
                </span>
              ),
            )}
          </span>
        )}
      </div>
      <span className="hvb">
        <IconButton icon="copy" label={t.copy} size="sm" onClick={() => void copy(entry.text)} />
        {entry.role === "user" && (
          <IconButton
            icon="undo"
            label={t.rewind}
            size="sm"
            onClick={() => actions.rewind(entry)}
          />
        )}
      </span>
    </div>
  );
}
function Operation({ entry: e, actions }: { entry: Tool; actions: EntryActions }) {
  const [expanded, setExpanded] = useState(false);
  const [icon, verb] = toolLabel(e);
  const change = edits(e)[0];
  const single = e.paths.length === 1 && e.paths[0];
  const label = e.command || e.title || single || e.toolKind || t.other;
  const target = change && e.diffs.length === 1 ? change.path : undefined;
  const file =
    !target && single && ["read", "image"].includes(e.toolKind ?? "") ? single : undefined;
  function click() {
    if (target) actions.open("changes", target);
    else if (file) actions.open("files", file);
    else setExpanded(!expanded);
  }
  const failed = e.status === "failed";
  return (
    <>
      <button
        type="button"
        className="op"
        title={visible(label)}
        onClick={click}
        aria-expanded={!target && !file ? expanded : undefined}
      >
        <span className={failed ? "rd" : e.toolKind === "web" ? "gr" : "k3"}>
          <Icon name={icon} size="s" />
        </span>
        <span className={cx("oc-verb", failed ? "rd" : "k2")}>{verb}</span>
        <bdi className={cx("el", (!!e.command || !!single) && "m t12")}>{visible(label)}</bdi>
        <span className="sp" />
        {change && <LineCount added={change.additions ?? 0} removed={change.deletions ?? 0} />}
        <span className="du n">
          {e.startedAt !== undefined && e.endedAt !== undefined
            ? duration(e.endedAt - e.startedAt)
            : ""}
        </span>
        <span className="ar k3">
          <Icon name="cr" size="xs" />
        </span>
      </button>
      {expanded && (
        <div className="outp m">
          <bdi>{visible(label)}</bdi>
          <Details info={e} />
        </div>
      )}
    </>
  );
}
function Operations({
  row,
  actions,
  searching,
}: {
  row: Extract<Row, { kind: "tools" }>;
  actions: EntryActions;
  searching: boolean;
}) {
  const [open, setOpen] = useState(!row.folded);
  return (
    <div className="box">
      {row.folded && (
        <button
          type="button"
          className="op"
          aria-expanded={open || searching}
          onClick={() => setOpen(!open)}
        >
          <Icon name="tool" size="s" />
          {t.calls(row.tools.length)}
          <span className="sp" />
          <span className="ar">
            <Icon name="cr" size="xs" />
          </span>
        </button>
      )}
      {(!row.folded || open || searching) &&
        row.tools.map((e) => <Operation entry={e} actions={actions} key={e.entryId} />)}
    </div>
  );
}
function Writing({ entry, actions }: { entry: Tool; actions: EntryActions }) {
  const { settings } = useSettings();
  const active = entry.status === "in_progress";
  const counts = edits(entry);
  return (
    <>
      {entry.diffs.map((diff, i) => {
        const change = counts[i];
        return (
          <div className="box" key={JSON.stringify([diff.path, i + 1])}>
            <div className="dh">
              {active ? <Spinner /> : <Icon name="pen" size="s" />}
              <b>{active ? t.writing : t.wrote}</b>
              <bdi className="m t12 el" title={visible(diff.path)}>
                {visible(diff.path)}
              </bdi>
              <span className="sp" />
              {change && <Tally change={change} />}
              <Button size="sm" onClick={() => actions.open("changes", diff.path)}>
                {t.view}
              </Button>
            </div>
            <DiffView
              path={diff.path}
              before={diff.oldText ?? undefined}
              after={diff.newText}
              tail={9}
              layout="unified"
              ignoreWhitespace={settings.diff.ignoreWhitespace}
            />
          </div>
        );
      })}
    </>
  );
}
export function EntryRow({
  row,
  actions,
  searching,
}: {
  row: Row;
  actions: EntryActions;
  searching: boolean;
}) {
  switch (row.kind) {
    case "message": {
      if (row.entry.role === "user" || row.entry.role === "steering")
        return <Prompt entry={row.entry} actions={actions} />;
      if (row.entry.role === "thought")
        return (
          <details className="oc-thought" open={searching || undefined}>
            <summary>{t.thought}</summary>
            <MarkdownText text={row.text} />
          </details>
        );
      return <MarkdownText text={row.text} />;
    }
    case "file":
      return (
        <button type="button" className="op" onClick={() => actions.open("files", row.text)}>
          <Icon name="file" size="s" />
          <bdi>{visible(row.text)}</bdi>
        </button>
      );
    case "tools":
      return <Operations row={row} actions={actions} searching={searching} />;
    case "writing":
      return <Writing entry={row.entry} actions={actions} />;
    case "plan":
      return (
        <div className="box oc-plan">
          <div className="dh">
            <Icon name="list" />
            <b>{t.steps}</b>
          </div>
          {row.markdown ? (
            <MarkdownText text={row.markdown} />
          ) : (
            <ol>
              {row.steps.map((s, i) => (
                <li key={JSON.stringify([s.content, i + 1])}>{s.content}</li>
              ))}
            </ol>
          )}
        </div>
      );
    case "divider":
      return (
        <div className="sysl">
          <span>{row.text}</span>
        </div>
      );
    case "approval": {
      const a = row.entry.approval;
      const answer = a.options.find((o) => o.optionId === a.selected);
      return (
        <details className="oc-history">
          <summary>
            {visible(a.title)} ·{" "}
            {a.status === "cancelled" ? (
              t.canceled
            ) : (
              <>
                {a.automatic ? t.automatic : t.approved} {visible(answer?.name ?? a.selected ?? "")}
              </>
            )}
          </summary>
          <Details info={a} />
        </details>
      );
    }
    case "question": {
      const q = row.entry.question;
      return (
        <div className="oc-history">
          {q.message} ·{" "}
          {q.status === "cancelled"
            ? t.canceled
            : q.answer
              ? Object.values(q.answer)
                  .map((value) => (value === true ? t.yes : value === false ? t.no : String(value)))
                  .join("、")
              : t.declined}
        </div>
      );
    }
    case "end":
      return (
        <div className="sysl">
          <Done />
          {t.done} {row.turn.endedAt && duration(row.turn.endedAt - row.turn.startedAt)}
        </div>
      );
  }
}
export function Progress({ progress }: { progress: SnapshotProgress }) {
  return (
    <div className="box f oc-progress">
      <Spinner />
      <b>
        {
          { after: t.after, before: t.backup, recovery: t.recovering, backup: t.saving }[
            progress.phase
          ]
        }
      </b>
      <span className="sp" />
      <span className="k3 n">{t.filesCount(progress.files.toLocaleString())}</span>
      <span className="k3 n">{(progress.bytes / 1e9).toFixed(2)} GB</span>
      <span className="bar oc-track" aria-hidden="true">
        <i />
      </span>
    </div>
  );
}
export interface FinishActions {
  restore: (redo: boolean) => void;
  save: () => void;
}
export function End({
  task,
  turn,
  actions,
  panel,
  count,
  web,
}: {
  task: Task;
  turn: Turn;
  actions: FinishActions;
  panel?: Panel;
  count: number;
  web: boolean;
}) {
  const copy = useCopy();
  const entries = useApp((s) => s.details.get(task.taskId)?.entries);
  function copyAnswer() {
    const messages = entries?.flatMap((e) =>
      e.turnId === turn.turnId && e.kind === "message" && e.role === "assistant" ? [e.text] : [],
    );
    if (messages?.length) void copy(messages.join(""));
  }
  const open = (panel: Panel) => openPanel(task.taskId, panel);
  return (
    <>
      <div className="end">
        {turn.undone ? (
          <>
            <Icon name="undo" size="s" />
            <b>{t.undone}</b>
            <span className="k3">{t.undoStatus}</span>
          </>
        ) : (
          <>
            <Done />
            <b>{t.done}</b>
            {turn.endedAt !== undefined && (
              <span className="k3 n hn">{duration(turn.endedAt - turn.startedAt)}</span>
            )}
            {count > 0 && (
              <>
                <span className="k2 n">{t.filesCount(count)}</span>
                <LineCount
                  added={task.summary?.additions ?? 0}
                  removed={task.summary?.deletions ?? 0}
                />
              </>
            )}
          </>
        )}
        <span className="sp" />
        {turn.canRedo && (
          <Button size="sm" kind="outline" onClick={() => actions.restore(true)}>
            <Icon name="redo" size="s" />
            {t.redo}
          </Button>
        )}
        {!turn.undone && count > 0 && panel !== "changes" && (
          <>
            <Button size="sm" onClick={() => actions.restore(false)}>
              {t.undo}
            </Button>
            <Button size="sm" kind={web ? undefined : "primary"} onClick={() => open("changes")}>
              {t.viewDiff}
            </Button>
          </>
        )}
        {!turn.undone && web && panel !== "web" && (
          <Button kind="primary" size="sm" onClick={() => open("web")}>
            {t.viewWeb}
          </Button>
        )}
      </div>
      <div className="acts">
        <IconButton size="sm" label={t.copyReply} icon="copy" onClick={copyAnswer} />
        <IconButton size="sm" label={t.tool} icon="spark" onClick={actions.save} />
      </div>
    </>
  );
}
