import type { Task } from "@olivercode/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { agentIcon, agentName } from "../../app/agents.ts";
import { batches, completed } from "../../app/batches.ts";
import { useClient } from "../../app/client.tsx";
import { folderName } from "../../app/list.ts";
import { go, type Route } from "../../app/route.ts";
import { Avatar, TaskStatus } from "../../app/shared.tsx";
import { isWaiting } from "../../app/status.ts";
import { useApp } from "../../app/store.ts";
import { text } from "../../app/text.ts";
import { Button, Empty, Icon, LineCount, Segmented } from "../../kit/basic.tsx";
import { TerminalSessions, useTerminals } from "../../panels/TerminalPanel/sessions.ts";
import { previewAddress } from "../../panels/WebPanel/address.ts";
import { WebPanel } from "../../panels/WebPanel.tsx";
import { useRead } from "../settings/useAction.ts";
import { canPut, PickButton } from "../task/CopyActions.tsx";
import { MarkdownText } from "../task/MarkdownText.tsx";
import { PathLabel } from "../task/PathLabel.tsx";
import { visible } from "../task/schema.ts";
import { changeNames, duration, skipNames, t as words } from "../task/text.ts";
import { timeline } from "../task/timeline.ts";
import { Badge, Reading } from "./TaskCell.tsx";
import { t } from "./text.ts";
import { useConversation } from "./useRequest.ts";
import { Todo } from "./WaitingList.tsx";
import "./board.css";
import "./batch.css";

type BatchRoute = Extract<Route, { page: "batch" }>;
type View = NonNullable<BatchRoute["view"]>;
function Explanation({ task }: { task: Task }) {
  const { detail, failed, retry } = useConversation(task.taskId);
  if (!detail) return <Reading failed={failed} retry={retry} />;
  const reply = timeline(detail.entries, detail.turns, "result", false, task.workDir).findLast(
    (row) =>
      row.turnId === task.turnId &&
      row.kind === "message" &&
      row.entry.role === "assistant" &&
      row.text.trim(),
  );
  return reply ? <MarkdownText text={visible(reply.text)} /> : <Empty>{t.noAnswer}</Empty>;
}
function Changes({ task }: { task: Task }) {
  const { engine } = useClient();
  const { taskId } = task;
  const { result, retry } = useRead(
    useCallback(async () => {
      const r = await engine.request({ type: "task_changes", taskId });
      if (r.type !== "task_changes") throw new Error("invalid_response");
      return r;
    }, [engine, taskId]),
  );
  if (!result) return <Reading failed={result === null} retry={retry} />;
  if (!result.changes.length && !result.skipped.length) return <Empty>{words.noChanges}</Empty>;
  return (
    <div className="oc-batch-files">
      {result.changes.map((c) => (
        <button
          type="button"
          key={c.path}
          className="fr"
          onClick={() => go({ page: "task", taskId, panel: "changes", path: c.path })}
        >
          <span className="k3">
            <Icon name="file" size="s" />
          </span>
          <PathLabel path={c.path} cwd={task.workDir} />
          <span className="sp" />
          {!c.additions && !c.deletions ? (
            <span className="tag">{changeNames[c.kind]}</span>
          ) : (
            <LineCount added={c.additions ?? 0} removed={c.deletions ?? 0} />
          )}
        </button>
      ))}
      {result.skipped.map((s) => (
        <div key={s.path} className="fr am">
          <PathLabel path={s.path} cwd={task.workDir} />
          <span className="sp" />
          {skipNames[s.reason]}
        </div>
      ))}
    </div>
  );
}

function Column({
  task,
  view,
  available,
}: {
  task: Task;
  view: View;
  available: (id: string, web: boolean) => void;
}) {
  const { taskId, summary, startedAt, endedAt } = task;
  const name = visible(agentName(task.agentId));
  const model = useApp(
    (s) => s.agents.get(task.agentId)?.status.models.find((m) => m.id === task.modelId)?.name,
  );
  const sessions = useTerminals(task);
  const url = previewAddress(sessions.sessions);
  const ready = completed(task);
  const web = ready && !!url;
  const box = useRef<HTMLElement>(null);
  const [visibleColumn, show] = useState(false);
  useEffect(() => {
    available(taskId, web);
    return () => available(taskId, false);
  }, [taskId, web, available]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => show(!!entry && entry.intersectionRatio >= 0.99),
      { root: el.parentElement, threshold: 0.99 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const open = () => go({ page: "task", taskId });
  return (
    <section ref={box} className="bc" aria-label={name}>
      <div className="bh">
        <Avatar icon={agentIcon(task.agentId)} />
        <span className="el">
          <b>{name}</b> <span className="k3 t12">{model && visible(model)}</span>
        </span>
        <span className="sp" />
        <Badge task={task} />
        {startedAt !== undefined && endedAt !== undefined && (
          <span className="k3 n t12">{duration(endedAt - startedAt)}</span>
        )}
      </div>
      <div className="bb">
        {!ready ? (
          isWaiting(task) ? (
            <Todo task={task} saving={false} />
          ) : (
            <div className="oc-batch-state">
              <TaskStatus task={task} />
              <Explanation task={task} />
            </div>
          )
        ) : view === "say" ? (
          <Explanation task={task} />
        ) : view === "web" && web ? (
          visibleColumn && (
            <TerminalSessions.Provider value={sessions}>
              <WebPanel task={task} path={url} />
            </TerminalSessions.Provider>
          )
        ) : (
          <Changes key={task.turnId} task={task} />
        )}
      </div>
      <div className="bf">
        {summary && (
          <>
            <span className="k2 n">{t.fileCount(summary.files)}</span>
            <LineCount added={summary.additions} removed={summary.deletions} />
          </>
        )}
        <span className="sp" />
        <Button size="sm" onClick={open}>
          {ready ? t.edit : t.review}
        </Button>
        {canPut(task) && <PickButton task={task} />}
      </div>
    </section>
  );
}

export default function BatchPage({ route }: { route: BatchRoute }) {
  const tasks = useApp((s) => s.tasks);
  const batch = useMemo(() => batches(tasks).get(route.batchId), [tasks, route.batchId]);
  const [web, setWeb] = useState(new Set<string>());
  const available = useCallback(
    (id: string, enabled: boolean) =>
      setWeb((old) => {
        if (enabled === old.has(id)) return old;
        const next = new Set(old);
        if (enabled) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  if (!batch)
    return (
      <main className="mid pn">
        <Empty>
          {t.batchGone} <Button onClick={() => go({ page: "board" })}>{text.openBoard}</Button>
        </Empty>
      </main>
    );
  const { first, members } = batch;
  const options: { value: View; label: string }[] = [
    { value: "diff", label: t.changes },
    { value: "say", label: t.say },
  ];
  if (web.size) options.unshift({ value: "web", label: t.web });
  const view = route.view === "say" ? "say" : route.view === "diff" || !web.size ? "diff" : "web";
  return (
    <main className="mid pn oc-batch">
      <div className="ph">
        <span className="k3">
          <Icon name="folder" size="s" />
        </span>
        <bdi className="k2 hn el" title={visible(first.projectDir)}>
          {visible(folderName(first.projectDir))}
        </bdi>
        <span className="k3 hn">/</span>
        <b className="el" title={visible(first.title)}>
          {visible(first.title) || text.untitled}
        </b>
        <span className="tag R hn">{t.together(members.length)}</span>
        <span className="sp" />
        <Segmented
          label={t.compare}
          size="sm"
          value={view}
          options={options}
          onChange={(v) => go({ ...route, view: v })}
        />
      </div>
      <div className="bt">
        {members.map((task) => (
          <Column key={task.taskId} task={task} view={view} available={available} />
        ))}
      </div>
    </main>
  );
}
