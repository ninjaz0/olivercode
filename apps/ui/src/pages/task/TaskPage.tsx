import type { Task } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { frontPanel, useProactive } from "../../app/organize/Behavior.tsx";
import { go, type Panel, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { Split } from "../../app/tabs/Split.tsx";
import { useAction } from "../../composer/actions.ts";
import { Composer } from "../../composer/Composer.tsx";
import { baseName, isComposing, issue } from "../../composer/model.ts";
import { Moved, MoveProposal, PeerJobs } from "../../computers/Move.tsx";
import { Button, Empty, Icon, Spinner } from "../../kit/basic.tsx";
import { hasLayer, useToast } from "../../kit/overlay.tsx";
import { DeviceActivity } from "../../panels/Devices/Activity.tsx";
import { d } from "../../panels/Devices/text.ts";
import { TerminalSessions, useTerminals } from "../../panels/TerminalPanel/sessions.ts";
import { BrowserActivity } from "../../panels/WebPanel/Activity.tsx";
import { previewAddress } from "../../panels/WebPanel/address.ts";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { TaskLink } from "../pr/shared.tsx";
import { TaskSwitches } from "../settings/tools";
import { TurnNotice } from "./Backup.tsx";
import { ReturnConclusion } from "./Branches.tsx";
import { ContextSheet } from "./ContextSheet.tsx";
import { Conversation } from "./Conversation.tsx";
import { direction } from "./direction.ts";
import { useBusyHelpers } from "./Helpers/index.tsx";
import { h } from "./Helpers/text.ts";
import { InlinePanel, More, openPanel, Restore, saveAsTool } from "./integrations.tsx";
import { Needs } from "./Needs.tsx";
import { RunningCommands } from "./Output.tsx";
import { Detail, Right, useChanges } from "./Overview.tsx";
import { relativeLabel } from "./path.ts";
import { Rewind } from "./Rewind.tsx";
import { visible } from "./schema.ts";
import { t } from "./text.ts";
import { type Message, projectPath } from "./timeline.ts";

function EmptyPage({ children }: { children: React.ReactNode }) {
  return (
    <main className="mid pn">
      <Empty>{children}</Empty>
    </main>
  );
}
export default function TaskPage({ taskId }: { taskId: string }) {
  const store = useStore();
  const ready = useApp((s) => s.ready);
  const task = useApp((s) => s.tasks.get(taskId));
  const loaded = useApp((s) => s.details.has(taskId));
  const [failed, setFailed] = useState(false);
  const exists = !!task;
  useEffect(() => {
    if (!ready || !exists || loaded || failed) return;
    let live = true;

    void store.open(taskId).then(
      () => {
        if (live && !store.get().details.has(taskId)) setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [ready, exists, loaded, taskId, store, failed]);
  if (!ready) return <EmptyPage>{t.loading}</EmptyPage>;
  if (!task)
    return (
      <EmptyPage>
        {t.missing} <Button onClick={() => go({ page: "new" })}>{t.create}</Button>
      </EmptyPage>
    );
  if (!loaded)
    return (
      <EmptyPage>
        {failed ? (
          <>
            {t.unavailable} <Button onClick={() => setFailed(false)}>{t.retry}</Button>
          </>
        ) : (
          <>
            <Spinner />
            {t.loading}
          </>
        )}
      </EmptyPage>
    );
  return <Workspace key={taskId} task={task} />;
}

function Workspace({ task }: { task: Task }) {
  const { taskId } = task;
  const client = useClient();
  const { settings } = useSettings();
  const toast = useToast();
  const store = useStore();
  const { run, pending } = useAction();
  const route = useRoute();
  const open = route.page === "task" ? route.open : undefined;
  const panel = route.page === "task" && settings.sidebar.rightOpen ? route.panel : undefined;
  const path = route.page === "task" ? route.path : undefined;
  const turn = useApp((s) =>
    s.details.get(taskId)?.turns.findLast((x) => x.turnId === task.turnId),
  );
  const original = useApp((s) => (task.forkedFrom ? s.tasks.get(task.forkedFrom) : undefined));
  const summary = useChanges(task, turn);
  const count = task.summary?.files ?? summary.changes.length;
  const terminals = useTerminals(task);
  const url = previewAddress(terminals.sessions);
  const web = !!url;
  const [inline, setInline] = useState<{ panel: Panel; path: string }>();
  const [rewind, setRewind] = useState<Message | undefined>(() =>
    open === "rewind"
      ? store
          .get()
          .details.get(taskId)
          ?.entries.find((e): e is Message => e.kind === "message" && e.role === "user")
      : undefined,
  );
  const [redo, setRedo] = useState<boolean | undefined>(() =>
    open === "undo" ? false : undefined,
  );

  const helping = useBusyHelpers(task);
  useProactive(task, helping, count);
  const busy =
    helping ||
    task.state === "running" ||
    task.state === "awaiting_approval" ||
    task.state === "awaiting_answer";
  const stop = () => void run(() => issue(client.engine, { type: "stop", taskId }));
  const keys = useKeys();
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || hasLayer() || isComposing(e) || e.repeat) return;
      if (
        keys.match(e, "stop") &&
        busy &&
        !task.recording &&
        !panel &&
        !document.querySelector(".oc-find") &&
        !(e.target instanceof HTMLElement && e.target.closest("input,select,.xterm,.oc-editing"))
      ) {
        e.preventDefault();
        stop();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const actions = {
    workDir: task.workDir,
    open: (target: Panel, raw: string) => {
      const path = projectPath(task.workDir, raw);
      if (!path) {
        toast(t.outside);
        return;
      }
      if (settings.openFilesIn === "dialog" && !(settings.showTabs && target === "files"))
        setInline({ panel: target, path });
      else openPanel(taskId, target, path);
    },
    rewind: (entry: Message) => {
      if (busy || task.state === "queued") toast(t.firstStop);
      else setRewind(entry);
    },
    restore: setRedo,
    save: () => {
      const entry = store
        .get()
        .details.get(taskId)
        ?.entries.find((e): e is Message => e.kind === "message" && e.role === "user");
      const first = store.get().details.get(taskId)?.page?.firstPrompt ?? entry?.text;
      if (!first || !saveAsTool(task, first)) toast(t.toolFailed);
    },
  };
  if (frontPanel(route, settings) && panel)
    return (
      <TerminalSessions value={terminals}>
        <main className="mid pn">
          <Detail task={task} panel={panel} count={count} path={path} />
        </main>
      </TerminalSessions>
    );
  return (
    <TerminalSessions value={terminals}>
      <main className="mid pn oc-task">
        <div className="ph oc-task-head">
          {task.delegate && (
            <Button
              size="sm"
              onClick={() => {
                if (task.delegate)
                  go({
                    page: "task",
                    taskId: task.delegate.parentTaskId,
                    panel: "helpers",
                    path: task.taskId,
                  });
              }}
            >
              {h.back}
            </Button>
          )}
          <span className="k3" title={visible(task.workDir)}>
            <Icon name="folder" size="s" />
          </span>
          <span className="k2 hn el oc-folder" title={visible(task.workDir)}>
            {visible(baseName(task.projectDir))}
          </span>
          <span className="k3 hn">/</span>
          <b className="el" dir={direction(task.title)} title={visible(task.title)}>
            {visible(relativeLabel(task.workDir, task.title))}
          </b>
          {task.createdByApp && (
            <span className="tag el" title={task.createdByApp}>
              来自 {visible(task.createdByApp)}
            </span>
          )}
          {task.workspace.kind === "copy" && (
            <span className="tag R" title={t.copyHint}>
              {t.copyTag}
            </span>
          )}
          <TaskLink id={taskId} />
          <More task={task} save={actions.save} />
          <span className="sp" />
          {!panel && (
            <>
              {settings.devices.enabled &&
                !settings.organizer?.hiddenPanels?.includes("devices") && (
                  <Button
                    size="sm"
                    kind="outline"
                    onClick={() =>
                      settings.sidebar.rightOpen
                        ? openPanel(taskId, "devices")
                        : setInline({ panel: "devices", path: d.title })
                    }
                  >
                    <Icon name="phone" size="s" />
                    {d.title}
                  </Button>
                )}
              {web && (
                <Button size="sm" kind="outline" onClick={() => openPanel(taskId, "web", url)}>
                  <Icon name="web" size="s" />
                  {t.preview}
                </Button>
              )}
              <Button
                size="sm"
                kind="outline"
                className="hn"
                onClick={() => openPanel(taskId, "files")}
              >
                <Icon name="folder" size="s" />
                {t.files}
              </Button>
            </>
          )}
          {busy && !task.recording ? (
            <Button size="sm" disabled={pending} onClick={stop}>
              {pending ? <Spinner /> : <Icon name="stop" size="s" />}
              {helping ? h.stopAll : t.stop}
            </Button>
          ) : (
            !task.recording &&
            !turn?.noBackup &&
            !!turn?.after &&
            !turn.undone &&
            count > 0 &&
            !panel && (
              <Button size="sm" onClick={() => setRedo(false)}>
                <Icon name="undo" size="s" />
                {t.undo}
              </Button>
            )
          )}
        </div>
        {original && (
          <div className="f oc-branch-actions">
            <button
              className="f oc-source bl"
              type="button"
              onClick={() => go({ page: "task", taskId: original.taskId })}
            >
              <Icon name="fork" size="s" />
              {t.branched}
              <bdi className="el">{visible(original.title)}</bdi>
              <Icon name="cr" size="xs" />
            </button>
            <ReturnConclusion task={task} original={original} turn={turn} />
          </div>
        )}
        <TurnNotice task={task} turn={turn} />
        <Conversation {...{ task, turn, panel, count, web, actions }} />
        <div className="dock oc-dock">
          {settings.devices.enabled && settings.devices.agent && (
            <DeviceActivity
              taskId={taskId}
              show={(id) =>
                settings.sidebar.rightOpen
                  ? openPanel(taskId, "devices", id)
                  : setInline({ panel: "devices", path: id })
              }
            />
          )}
          <BrowserActivity
            taskId={taskId}
            show={(path) =>
              settings.sidebar.rightOpen
                ? openPanel(taskId, "web", path)
                : setInline({ panel: "web", path })
            }
          />
          <RunningCommands
            task={task}
            show={(path) =>
              settings.sidebar.rightOpen
                ? openPanel(taskId, "web", path)
                : setInline({ panel: "web", path })
            }
          />
          <Needs task={task} />
          <PeerJobs task={task} />
          <MoveProposal task={task} />
          {task.transfer ? (
            <Moved task={task} />
          ) : (
            <Composer taskId={taskId} projectDir={task.projectDir} />
          )}
        </div>
      </main>
      {settings.sidebar.rightOpen &&
        (route.page === "task" && route.beside ? (
          <Split route={route} />
        ) : (
          <Right {...{ task, turn, summary, panel, path }} />
        ))}
      {route.page === "task" && open === "taskTools" && (
        <TaskSwitches task={task} close={() => go({ ...route, open: undefined })} />
      )}
      {open === "context" && <ContextSheet key={task.turnId} task={task} />}
      {inline && <InlinePanel {...inline} task={task} close={() => setInline(undefined)} />}
      {rewind && <Rewind task={task} entry={rewind} close={() => setRewind(undefined)} />}
      {redo !== undefined && <Restore task={task} redo={redo} close={() => setRedo(undefined)} />}
    </TerminalSessions>
  );
}
