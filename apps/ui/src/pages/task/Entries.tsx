import type { SnapshotProgress, Task, Turn } from "@olivercode/contracts";
import { type ReactNode, useContext, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useCopyPrompt } from "../../app/prompts.ts";
import type { Panel } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { branch } from "../../app/taskActions.ts";
import { text as appText } from "../../app/text.ts";
import { useAction } from "../../composer/actions.ts";
import { Thumbnail } from "../../composer/Thumbnail.tsx";
import { words } from "../../composer/text.ts";
import { DiffView } from "../../diff/DiffView.tsx";
import { Button, Done, Icon, IconButton, LineCount, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { VisualCard } from "../../render/VisualCard.tsx";
import { bytes } from "../settings/catalog.ts";
import { ToolApp } from "../settings/tools/ToolApp.tsx";
import { backupWarning } from "./Backup.tsx";
import { CopyControl, canPut } from "./CopyActions.tsx";
import { CopyAnswer } from "./CopyAnswer.tsx";
import { copySelection } from "./clipboard.ts";
import { direction } from "./direction.ts";
import { openPanel } from "./integrations.tsx";
import { FindText, LongText } from "./LongText.tsx";
import { responseLabel, stepLabel } from "./label.ts";
import { MarkdownText, useCopy } from "./MarkdownText.tsx";
import { Output } from "./Output.tsx";
import { Tally } from "./Overview.tsx";
import { PathLabel } from "./PathLabel.tsx";
import { PlanBody } from "./PlanBody.tsx";
import { projectPath, relativeLabel } from "./path.ts";
import { useReadAloud } from "./ReadAloud.tsx";
import { Details, ResponseDetails } from "./Requests.tsx";
import { visible } from "./schema.ts";
import { askAbout, quote, workspaceReady } from "./side.ts";
import { duration, t } from "./text.ts";
import {
  counts,
  edits,
  type Message,
  type ResponseEntry,
  type Row,
  type Tool,
} from "./timeline.ts";

export { useCopy } from "./MarkdownText.tsx";
export interface EntryActions {
  workDir: string;
  open: (panel: Panel, path: string) => void;
  rewind: (message: Message) => void;
}
function Attachments({ entry, actions }: { entry: Message; actions: EntryActions }) {
  const attachments = entry.attachments?.map((file, i) => ({ file, key: `${entry.entryId}-${i}` }));
  if (!attachments?.length) return null;
  return (
    <span className="oc-attachments">
      {attachments.map(({ file, key }) =>
        file.type === "file" ? (
          <button
            type="button"
            className="f"
            key={key}
            onClick={() => actions.open("files", file.path)}
          >
            <Thumbnail file={file} dir={actions.workDir} />
            <PathLabel path={file.path} cwd={actions.workDir} />
          </button>
        ) : (
          <span className="f" key={key}>
            <Thumbnail file={file} />
            {t.picture}
          </span>
        ),
      )}
    </span>
  );
}
function Prompt({
  entry,
  actions,
  canRewind,
}: {
  entry: Message;
  actions: EntryActions;
  canRewind: boolean;
}) {
  const copy = useCopy();
  const copyLink = useCopyPrompt();
  const model = useApp((s) => s.tasks.get(entry.taskId)?.modelId);
  return (
    <div
      className="me"
      data-source={entry.entryId}
      data-task={entry.taskId}
      data-turn={entry.turnId}
    >
      <div>
        {entry.text.length > 32768 ? (
          <LongText text={entry.text} />
        ) : (
          <span dir={direction(entry.text)} className="oc-say">
            {entry.text}
          </span>
        )}
        <Attachments entry={entry} actions={actions} />
      </div>
      <span className="hvb">
        <IconButton icon="copy" label={t.copy} size="sm" onClick={() => void copy(entry.text)} />
        {entry.text.trim() && (
          <IconButton
            icon="link"
            label={words.copyLink}
            size="sm"
            onClick={() => void copyLink({ text: entry.text, model, taskId: entry.taskId })}
          />
        )}
        {canRewind && (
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
function Operation({ entry: e, actions }: { entry: Tool | ResponseEntry; actions: EntryActions }) {
  const [expanded, setExpanded] = useState(false);
  const cwd = actions.workDir;
  const { icon, verb, subject, path, title } =
    e.kind === "tool" ? stepLabel(e, cwd) : responseLabel(e, cwd);
  const tool = e.kind === "tool" ? e : e.kind === "approval" ? e.tool : undefined;
  const change = tool && counts(tool);
  const local = path && projectPath(cwd, path);
  const target = local && tool && tool.diffs.length === 1 ? tool.diffs[0]?.path : undefined;
  const file = local && tool && ["read", "image"].includes(tool.toolKind ?? "") ? path : undefined;
  const opensPanel =
    e.kind === "tool" && !tool?.trimmed && !tool?.diffLines?.length && (target || file);
  const failed = tool?.status === "failed";
  function click() {
    if (opensPanel && target) actions.open("changes", target);
    else if (opensPanel && file) actions.open("files", file);
    else setExpanded(!expanded);
  }
  return (
    <>
      <button
        type="button"
        className="op"
        title={title}
        onClick={click}
        aria-expanded={opensPanel ? undefined : expanded}
      >
        <span className={failed ? "rd" : tool?.toolKind === "web" ? "gr" : "k3"}>
          <Icon name={icon} size="s" />
        </span>
        <span className={cx("oc-verb", failed ? "rd" : "k2")}>{verb}</span>
        {path ? (
          <PathLabel path={path} cwd={cwd} title={title} className="m t12" />
        ) : (
          <bdi className={cx("el", !!tool?.command && "m t12")}>{subject}</bdi>
        )}
        <span className="sp" />
        {(tool?.status === "in_progress" || tool?.status === "pending") && <Spinner />}
        {tool?.backgroundCommand && (
          <span className="k3 t12">
            {tool.status === "cancelled"
              ? "已停止"
              : tool.status === "in_progress"
                ? tool.backgroundCommand.state === "paused"
                  ? "已暂停"
                  : "后台运行中"
                : "后台命令"}
          </span>
        )}
        {tool?.trimmed && <span className="k3 t12">{t.trimmed}</span>}
        {change && <LineCount {...change} />}
        {tool?.startedAt !== undefined && tool.endedAt !== undefined && (
          <span className="du n">{duration(tool.endedAt - tool.startedAt)}</span>
        )}
        <span className="ar k3">
          <Icon name="cr" size="xs" />
        </span>
      </button>
      {expanded && (
        <div className="outp m">
          {tool?.diffLines?.map(({ path, oldLines, newLines }) => (
            <div className="oc-trimmed" key={`${path}:${oldLines}:${newLines}`}>
              <PathLabel cwd={cwd} path={path} />
              <span className="n k2">{t.diffLines(oldLines, newLines)}</span>
            </div>
          ))}
          {tool && !tool.trimmed && (tool.command || tool.toolKind === "execute") && (
            <Output tool={tool} />
          )}
          {e.kind === "tool" ? (
            <>
              <bdi>{visible(relativeLabel(cwd, e.title))}</bdi>
              <Details info={e} cwd={cwd} />
            </>
          ) : (
            <>
              <ResponseDetails entry={e} cwd={cwd} />
              {target && (
                <Button size="sm" onClick={() => actions.open("changes", target)}>
                  {t.viewDiff}
                </Button>
              )}
            </>
          )}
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
  const [open, setOpen] = useState(false);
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
              <PathLabel
                path={diff.path}
                cwd={actions.workDir}
                className="m t12"
                title={visible(entry.title)}
              />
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
function ReplyActions({
  taskId,
  entryId,
  text,
  messageId,
  sourceId,
  turnId,
  visual,
  save,
}: {
  taskId: string;
  entryId: string;
  text: string;
  messageId?: string;
  sourceId: string;
  turnId: string;
  visual?: boolean;
  save?: () => void;
}) {
  const client = useClient();
  const store = useStore();
  const task = useApp((s) => s.tasks.get(taskId));
  const side = useApp((s) => task && s.agents.get(task.agentId)?.status.capabilities.readOnly);
  const { run, pending } = useAction();
  const read = useReadAloud(() => text);
  if (!task) return null;
  const ready = workspaceReady(task) && task.box !== "archived";
  return (
    <>
      <div className="acts">
        <CopyAnswer {...{ entryId, taskId, text, messageId, visual }} />
        {read.button}
        {ready && side && (
          <IconButton
            size="sm"
            label={t.sideAsk}
            icon="msg"
            onClick={() => askAbout(client, task, store.get().sides)}
          />
        )}
        <IconButton
          size="sm"
          label={t.branch}
          icon="fork"
          disabled={pending}
          onClick={() => void run(() => branch(client.engine, task, entryId))}
        />
        {save && <IconButton size="sm" label={t.tool} icon="spark" onClick={save} />}
        {ready && (
          <IconButton
            size="sm"
            className="oc-key-quote"
            label={t.quote}
            icon="quote"
            onClick={() =>
              quote(client, taskId, text, t.quote, { taskId, entryId: sourceId, turnId })
            }
          />
        )}
      </div>
      {read.bar}
    </>
  );
}
function FoldedMessage({
  title,
  reveal,
  children,
}: {
  title: string;
  reveal: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="oc-thought"
      open={reveal || expanded}
      onToggle={(event) => {
        if (!reveal) setExpanded(event.currentTarget.open);
      }}
    >
      <summary>{title}</summary>
      {children}
    </details>
  );
}

export function EntryRow({
  row,
  actions,
  searching,
  showActions,
}: {
  showActions: boolean;
  row: Row;
  actions: EntryActions;
  searching: boolean;
}) {
  const { settings } = useSettings();
  const match = useContext(FindText);
  switch (row.kind) {
    case "message": {
      if (row.entry.role === "user" || row.entry.role === "steering")
        return <Prompt entry={row.entry} actions={actions} canRewind={row.canRewind} />;
      if (row.entry.role === "thought")
        return (
          <FoldedMessage title={t.thought} reveal={searching}>
            <MarkdownText text={row.text} />
          </FoldedMessage>
        );
      const answer = (
        <div
          className="oc-answer"
          data-reply={row.lastId}
          data-source={row.key}
          data-task={row.entry.taskId}
          data-turn={row.turnId}
          onCopy={copySelection}
        >
          {row.entry.appRef && (
            <ToolApp taskId={row.entry.taskId} turnId={row.turnId} appRef={row.entry.appRef} />
          )}
          {row.entry.visual ? (
            <VisualCard visual={row.entry.visual} text={row.text} reveal={!!match} />
          ) : (
            <MarkdownText text={row.text} />
          )}
          <Attachments entry={row.entry} actions={actions} />
          {showActions && (
            <ReplyActions
              taskId={row.entry.taskId}
              entryId={row.lastId}
              sourceId={row.key}
              turnId={row.turnId}
              messageId={row.entry.messageId}
              visual={!!row.entry.visual}
              text={row.text}
            />
          )}
        </div>
      );
      return row.entry.background && settings.foldBackground ? (
        <FoldedMessage title={t.backgroundProgress} reveal={searching}>
          {answer}
        </FoldedMessage>
      ) : (
        answer
      );
    }
    case "file":
      return (
        <button type="button" className="op" onClick={() => actions.open("files", row.path)}>
          <Icon name="file" size="s" />
          <PathLabel path={row.path} cwd={actions.workDir} />
        </button>
      );
    case "tools":
      return <Operations row={row} actions={actions} searching={searching} />;
    case "writing":
      return <Writing entry={row.entry} actions={actions} />;
    case "plan":
      if (row.markdown?.trim())
        return (
          <div
            data-source={row.key}
            data-turn={row.turnId}
            data-task={row.taskId}
            onCopy={copySelection}
          >
            <PlanBody markdown={row.markdown} workDir={actions.workDir} reveal={searching} />
          </div>
        );
      return (
        <div className="box oc-plan">
          <div className="dh">
            <Icon name="list" />
            <b>{t.steps}</b>
          </div>
          <ol>
            {row.steps.map((s, i) => (
              <li key={JSON.stringify([s.content, i + 1])}>
                {relativeLabel(actions.workDir, s.content)}
              </li>
            ))}
          </ol>
        </div>
      );
    case "divider":
      return (
        <div className="sysl">
          <span>{row.text}</span>
        </div>
      );
    case "approval":
    case "question":
      return (
        <div className="box">
          <Operation entry={row.entry} actions={actions} />
        </div>
      );
    case "end":
      return (
        <div className="sysl">
          <Done />
          {t.done} {turnDuration(row.turn)}
          {backupWarning(row.turn) && <span className="am">{backupWarning(row.turn)}</span>}
        </div>
      );
  }
}
function turnDuration(turn: Turn) {
  const stopped = turn.agentEndedAt ?? turn.endedAt;
  return stopped === undefined ? null : duration(stopped - turn.startedAt);
}
export function Progress({
  progress,
  recording,
}: {
  progress: SnapshotProgress;
  recording?: boolean;
}) {
  return (
    <div className="box f oc-progress">
      <Spinner />
      <b>
        {progress.copying
          ? appText.copying
          : recording
            ? appText.recording
            : { after: t.after, before: t.backup, recovery: t.recovering, backup: t.saving }[
                progress.phase
              ]}
      </b>
      <span className="sp" />
      <span className="k3 n">{t.filesCount(progress.files.toLocaleString())}</span>
      <span className="k3 n">{bytes(progress.bytes)}</span>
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
  answer,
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
  answer?: Extract<Row, { kind: "message" }>;
  panel?: Panel;
  count: number;
  web: boolean;
}) {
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
            {(turn.agentEndedAt ?? turn.endedAt) !== undefined && (
              <span className="k3 n hn">{turnDuration(turn)}</span>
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
            {!turn.noBackup && (
              <Button size="sm" onClick={() => actions.restore(false)}>
                {t.undo}
              </Button>
            )}
            <Button
              size="sm"
              kind={web || canPut(task) ? undefined : "primary"}
              onClick={() => open("changes")}
            >
              {t.viewDiff}
            </Button>
          </>
        )}
        {!turn.undone && web && panel !== "web" && (
          <Button kind={canPut(task) ? undefined : "primary"} size="sm" onClick={() => open("web")}>
            {t.viewWeb}
          </Button>
        )}
        {!turn.undone && <CopyControl task={task} where="end" />}
      </div>
      <CopyControl task={task} where="status" />
      {answer && (
        <ReplyActions
          taskId={task.taskId}
          entryId={answer.lastId}
          sourceId={answer.key}
          turnId={answer.turnId}
          messageId={answer.entry.messageId}
          visual={!!answer.entry.visual}
          text={answer.text}
          save={actions.save}
        />
      )}
    </>
  );
}
