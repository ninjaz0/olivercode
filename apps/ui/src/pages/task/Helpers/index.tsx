import type { AppClient, NativeHelper, Task } from "@olivercode/contracts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { agentIcon, agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { go } from "../../../app/route.ts";
import { useSettings } from "../../../app/settings.tsx";
import { Avatar, clock, TaskTime } from "../../../app/shared.tsx";
import { isBusy, isWaiting, statusOf } from "../../../app/status.ts";
import { useApp, useStore, useTaskDetail } from "../../../app/store.ts";
import { useAction } from "../../../composer/actions.ts";
import { isComposing, issue } from "../../../composer/model.ts";
import {
  Button,
  Done,
  Empty,
  Failed,
  Icon,
  Segmented,
  Spinner,
  Waiting,
} from "../../../kit/basic.tsx";
import { CopyControl } from "../CopyActions.tsx";
import { ApprovalCard, QuestionCard } from "../Requests.tsx";
import { visible } from "../schema.ts";
import { timeline } from "../timeline.ts";
import { h, nativeState } from "./text.ts";
import "./helpers.css";

function useHelpers(task: Task) {
  const tasks = useApp((s) => s.tasks);
  return useMemo(
    () =>
      [...tasks.values()].filter(
        (t) => t.delegate?.parentTaskId === task.taskId || t.delegate?.rootTaskId === task.taskId,
      ),
    [task.taskId, tasks],
  );
}
export function useHasHelpers(task: Task) {
  return !!useHelpers(task).length || !!task.nativeHelpers?.length;
}
export function useBusyHelpers(task: Task) {
  return useHelpers(task).some((t) => isBusy(t) && t.state !== "login_required");
}
function open(task: Task, id?: string) {
  go({ page: "task", taskId: task.taskId, panel: "helpers", path: id });
}
function full(task: Task) {
  go({ page: "task", taskId: task.taskId });
}
function counts(children: Task[], native: NativeHelper[]) {
  const n =
    children.filter((t) => t.state === "running").length +
    native.filter((t) => t.state === "running").length;
  const queued = children.filter((t) => t.state === "queued").length;
  return [
    n ? h.running(n) : undefined,
    queued ? h.queued(queued) : undefined,
    children.some(isWaiting) ? h.waiting : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function HelpersBadge({ task }: { task: Task }) {
  const children = useHelpers(task);
  const native = task.nativeHelpers ?? [];
  if (!children.length && !native.length) return null;
  const label = counts(children, native);
  return (
    <Button size="sm" className="oc-helper-badge" onClick={() => open(task)} title={h.charge}>
      <Icon name="people" size="s" />
      {label || h.summary(children.length + native.length)}
    </Button>
  );
}
function Progress({ task }: { task: Task }) {
  const { text } = statusOf(task);
  const label = visible(task.state === "running" && task.progress ? task.progress.label : text);
  return (
    <span className="s k2">
      <span className="el" title={label}>
        {label}
      </span>
    </span>
  );
}
function Mark({ task }: { task: Task }) {
  switch (statusOf(task).tone) {
    case "run":
      return <Spinner />;
    case "bad":
      return <Failed />;
    case "done":
      return <Done />;
    case "wait":
      return <Waiting />;
    default:
      return <Icon name="clock" size="s" />;
  }
}
function keyOf(child: NativeHelper) {
  return JSON.stringify([child.sessionId, child.childId]);
}
export function Helpers({ task, inline = false }: { task: Task; inline?: boolean }) {
  const children = useHelpers(task);
  const native = task.nativeHelpers ?? [];
  const total = children.length + native.length;
  if (!total) return null;
  return (
    <section
      className={`pn oc-helpers${inline ? " oc-helpers-inline" : ""}`}
      aria-label={h.helpers}
    >
      <div className="ph">
        {inline && <Icon name="people" />}
        <b>{h.helpers}</b>
        <span className="k3 t12 n">{total}</span>
        <span className="k2 t12 el">{counts(children, native)}</span>
        <span className="sp" />
        <Button size="sm" onClick={() => open(task)}>
          {h.open}
        </Button>
      </div>
      <div className="oc-helper-rows">
        {children.map((t) => (
          <button
            type="button"
            className="oc-helper-row"
            key={t.taskId}
            onClick={() => open(task, t.taskId)}
          >
            <Mark task={t} />
            <Icon name={agentIcon(t.agentId)} size="s" />
            <b className="el" title={visible(t.title)}>
              {visible(t.title)}
            </b>
            {inline && (
              <span className="k3 t12 el oc-helper-model">
                {visible(t.modelId ?? agentName(t.agentId))}
              </span>
            )}
            <Progress task={t} />
            <TaskTime task={t} />
          </button>
        ))}
        {native.map((t) => (
          <button
            type="button"
            className="oc-helper-row"
            key={keyOf(t)}
            onClick={() => open(task, keyOf(t))}
          >
            <Icon name="people" size="s" />
            <Icon name={agentIcon(task.agentId)} />
            <bdi className="el">{visible(t.title)}</bdi>
            {inline && <span className="oc-helper-model" />}
            <span className="k2 t12">{nativeState[t.state]}</span>
            <span className="k3 t12">{h.readOnly}</span>
          </button>
        ))}
      </div>
      {inline && <div className="k3 t12 oc-helper-foot">{h.charge}</div>}
    </section>
  );
}
function ChildNeed({ task }: { task: Task }) {
  const detail = useTaskDetail(task.taskId);
  const entry = detail?.entries.find(
    (e) =>
      e.turnId === task.turnId &&
      ((e.kind === "approval" && e.approval.status === "pending") ||
        (e.kind === "question" && e.question.status === "pending")),
  );
  return (
    <div className="oc-helper-need">
      <button className="bl el" type="button" onClick={() => full(task)}>
        {h.from} · <bdi>{visible(task.title)}</bdi>
      </button>
      {entry?.kind === "approval" ? (
        <ApprovalCard key={entry.entryId} task={task} approval={entry.approval} />
      ) : entry?.kind === "question" ? (
        <QuestionCard
          key={entry.entryId}
          entryId={entry.entryId}
          task={task}
          question={entry.question}
        />
      ) : (
        <Button size="sm" onClick={() => full(task)}>
          {task.secret ? h.fill : h.open}
        </Button>
      )}
    </div>
  );
}
export function HelpersRequests({ task }: { task: Task }) {
  return (
    <>
      {useHelpers(task)
        .filter(isWaiting)
        .map((t) => (
          <ChildNeed key={t.taskId} task={t} />
        ))}
    </>
  );
}

type Draft = { text: string; start: number; end: number };
const drafts = new WeakMap<AppClient, Map<string, Draft>>();
function Direct({ task }: { task: Task }) {
  const client = useClient();
  const { taskId } = task;
  const { run, pending } = useAction();
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, set] = useState(() => drafts.get(client)?.get(taskId)?.text ?? "");
  useLayoutEffect(() => {
    const el = input.current;
    const saved = drafts.get(client)?.get(taskId);
    if (saved) el?.setSelectionRange(saved.start, saved.end);
    return () => {
      const draft = drafts.get(client)?.get(taskId);
      if (el && draft && draft.text === el.value) {
        draft.start = el.selectionStart;
        draft.end = el.selectionEnd;
      }
    };
  }, [client, taskId]);
  function change(value: string) {
    set(value);
    const saved = drafts.get(client) ?? new Map<string, Draft>();
    if (value)
      saved.set(taskId, {
        text: value,
        start: input.current?.selectionStart ?? value.length,
        end: input.current?.selectionEnd ?? value.length,
      });
    else saved.delete(taskId);
    drafts.set(client, saved);
  }
  function send() {
    if (!text.trim() || pending) return;
    void run(async () => {
      await issue(
        client.engine,
        isBusy(task)
          ? { type: "enqueue", taskId, text, queueId: crypto.randomUUID(), when: "next_step" }
          : { type: "send", taskId, text },
      );
      if (drafts.get(client)?.get(taskId)?.text === text) change("");
    });
  }
  return (
    <div className="oc-helper-input">
      <textarea
        ref={input}
        aria-label={h.reply}
        placeholder={h.reply}
        rows={2}
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !isComposing(e.nativeEvent)) {
            e.preventDefault();
            send();
          }
        }}
      />
      <Button size="sm" kind="primary" disabled={pending || !text.trim()} onClick={send}>
        {pending ? <Spinner /> : isBusy(task) ? h.queuedMessage : h.send}
      </Button>
    </div>
  );
}
function Child({ task }: { task: Task }) {
  const { taskId, agentId } = task;
  const detail = useTaskDetail(taskId);
  const failed = useApp((s) => s.detailErrors?.has(taskId));
  const { engine } = useClient();
  const store = useStore();
  const { run, pending } = useAction();
  const { settings } = useSettings();
  const view = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const rows = useMemo(
    () => (detail ? timeline(detail.entries, detail.turns, "all").slice(-80) : []),
    [detail],
  );
  useLayoutEffect(() => {
    if (view.current && following.current && rows.length)
      view.current.scrollTop = view.current.scrollHeight;
  }, [rows]);
  return (
    <>
      <div className="tl oc-helper-head">
        <Avatar icon={agentIcon(agentId)} />
        <b className="el">
          {agentName(agentId)} · {visible(task.modelId ?? h.defaultModel)}
        </b>
        <TaskTime task={task} />
        <span className="sp" />
        {isBusy(task) && task.state !== "login_required" && (
          <Button
            size="sm"
            disabled={pending}
            onClick={() => void run(() => issue(engine, { type: "stop", taskId }))}
          >
            {pending ? <Spinner /> : <Icon name="stop" size="s" />}
            {h.stop}
          </Button>
        )}
      </div>
      <div className="oc-helper-about">
        <bdi>{visible(task.title)}</bdi>
        <div className="f k2 t12">
          <Mark task={task} />
          <Progress task={task} />
          <span className="sp" />
          {task.delegate?.copy ? h.copy : h.shared}
        </div>
      </div>
      <div
        className="pb oc-helper-feed"
        ref={view}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 22;
        }}
      >
        {failed ? (
          <Empty>
            {h.loadError}
            <Button size="sm" onClick={() => void store.open(taskId).catch(() => {})}>
              {h.retry}
            </Button>
          </Empty>
        ) : !detail ? (
          <Empty>
            <Spinner />
          </Empty>
        ) : (
          <>
            {rows.map((r) => {
              if (r.kind === "message" && r.entry.role !== "thought")
                return (
                  <div
                    key={r.key}
                    className={
                      r.entry.role === "user" || r.entry.role === "steering"
                        ? "oc-helper-me"
                        : "oc-helper-message"
                    }
                  >
                    <span className="k3 n t12">{clock(r.entry.at, settings.clock)}</span>
                    <Icon name="msg" size="s" />
                    <bdi>{visible(r.text)}</bdi>
                  </div>
                );
              if (r.kind === "tools" || r.kind === "writing")
                return (r.kind === "tools" ? r.tools : [r.entry]).map((tool) => (
                  <div className="oc-helper-tool" key={tool.entryId}>
                    <span className="k3 n t12">{clock(tool.at, settings.clock)}</span>
                    <Icon name="file" size="s" />
                    <bdi className="el">{visible(tool.title)}</bdi>
                  </div>
                ));
              return null;
            })}
            {detail.queue.map((item) => (
              <div className="k3 t12" key={item.queueId}>
                {h.queuedMessage} · <bdi>{visible(item.text)}</bdi>
              </div>
            ))}
          </>
        )}
        <Button size="sm" onClick={() => full(task)}>
          {h.log}
        </Button>
      </div>
      {!isBusy(task) && task.delegate?.copy && <CopyControl task={task} where="foot" />}
      <Direct task={task} />
    </>
  );
}
export function HelpersPanel({ task, path }: { task: Task; path?: string }) {
  const children = useHelpers(task);
  const native = task.nativeHelpers ?? [];
  const options = [
    ...children.map((t) => ({
      value: t.taskId,
      label: <bdi className="el">{visible(t.title)}</bdi>,
      title: visible(t.title),
    })),
    ...native.map((t) => ({
      value: keyOf(t),
      label: <bdi className="el">{visible(t.title)}</bdi>,
      title: visible(t.title),
    })),
  ];
  const selected = options.find((o) => o.value === path)?.value ?? options[0]?.value;
  if (!selected) return <Empty>{h.none}</Empty>;
  const child = children.find((t) => t.taskId === selected);
  const report = native.find((t) => keyOf(t) === selected);
  return (
    <>
      <div className="tl oc-helper-tabs">
        <Segmented
          size="sm"
          label={h.helpers}
          value={selected}
          options={options}
          onChange={(id) => open(task, id)}
        />
      </div>
      {child && <Child key={child.taskId} task={child} />}
      {report && (
        <div className="pb oc-helper-feed">
          <bdi>{visible(report.title)}</bdi>
          <div className="k2">
            {nativeState[report.state]} · {h.native}
          </div>
          {report.detail && <bdi>{visible(report.detail)}</bdi>}
        </div>
      )}
    </>
  );
}
