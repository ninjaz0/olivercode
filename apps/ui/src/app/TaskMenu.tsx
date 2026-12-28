import type { Task } from "@olivercode/contracts";
import { useState, useSyncExternalStore } from "react";
import { draftFor } from "../composer/draft.ts";
import { Button, Icon, Key, Spinner } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { type Anchor, Popover, useToast } from "../kit/overlay.tsx";
import { viewSchedule } from "../pages/auto/shared/text.ts";
import { workspaceReady } from "../pages/task/side.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useClient } from "./client.tsx";
import {
  batch,
  command,
  inverse,
  type Placement,
  type Preset,
  restoreBox,
  snooze,
} from "./commands.ts";
import { Dialog } from "./Dialog.tsx";
import { currentRoute, go } from "./route.ts";
import { useSettings } from "./settings.tsx";
import { composing, MenuItems, useOperation, useSave } from "./shared.tsx";

import { useApp, useStore } from "./store.ts";
import { branch } from "./taskActions.ts";
import { text } from "./text.ts";
import { order } from "./undo.ts";

type Menu = "context" | "manage" | "open" | "later" | "bulk";
type Form = "rename" | "group" | "delete" | "date";
type Layer = { kind: Menu | Form; ids: string[]; anchor: Anchor };
export type SaveTool = (task: Task) => void | Promise<void>;
export type OfferUndo = (message: string, undo: () => Promise<void>, id?: number) => void;
type Callbacks = {
  offerUndo: OfferUndo;
  onSaveTool?: SaveTool;
  onFinished: (ids: string[]) => void;
  mac: boolean;
};

export function useTaskMenu({ offerUndo, onSaveTool, onFinished, mac }: Callbacks) {
  const keys = useKeys();
  const [layer, setLayer] = useState<Layer>();
  const { busy, run } = useOperation();
  const { settings } = useSettings();
  const client = useClient();
  const oldest = useApp((s) =>
    layer?.kind === "context" ? s.details.get(layer.ids[0] ?? "")?.queue[0] : undefined,
  );
  const currentDraft =
    layer?.kind === "context" && layer.ids[0] ? draftFor(client, layer.ids[0]) : undefined;
  const writing = useSyncExternalStore(
    currentDraft?.subscribe ?? (() => () => {}),
    currentDraft?.get ?? (() => undefined),
  );
  const store = useStore();
  const toast = useToast();
  const save = useSave();
  const { engine } = client;
  function resolve(ids: string[]) {
    const tasks = ids.map((id) => store.get().tasks.get(id)).filter((t) => !!t);
    if (!tasks.length || tasks.length !== ids.length) throw new Error("not_found");
    return tasks;
  }
  const close = () => setLayer(undefined);
  function complete(ids: string[]) {
    close();
    onFinished(ids);
  }
  function leave(ids: string[]) {
    const route = currentRoute();
    if (route.page === "task" && ids.includes(route.taskId)) go({ page: "new" });
  }
  function move(ids: string[], placement: Placement) {
    const id = order();
    void run(async () => {
      if (placement.wakeAt !== undefined && placement.wakeAt <= Date.now())
        throw new Error("changed");
      const { done, failed, error } = await batch(resolve(ids), (task) =>
        command(engine, {
          type: "set_box",
          taskId: task.taskId,
          ...placement,
          expectedRevision: task.sidebarRevision ?? 0,
        }),
      );
      if (!done.length) {
        toast(error ?? text.rejected);
        return;
      }
      const applied = done.map((t) => t.taskId);
      complete(failed.map((t) => t.taskId));
      if (placement.box !== "active") leave(applied);
      offerUndo(
        error ??
          {
            settled: text.settledDone,
            archived: text.archived,
            snoozed: text.reminded,
            active: text.restored,
          }[placement.box],
        async () => {
          const result = await batch(done, (t) =>
            restoreBox(engine, t, placement, store.get().tasks.get(t.taskId)),
          );
          toast(result.error ?? text.undoneBox);
        },
        id,
      );
    });
  }
  function remove(ids: string[]) {
    void run(async () => {
      const { done, failed, error } = await batch(resolve(ids), (t) =>
        command(engine, { type: "delete", taskId: t.taskId }),
      );
      if (done.length) {
        complete(failed.map((t) => t.taskId));
        leave(done.map((t) => t.taskId));
      }
      toast(error ?? text.deleted);
    });
  }
  function open(kind: Menu | Form, ids: string[], anchor: Anchor, confirm = false) {
    if (busy) return;
    if (kind === "context" && ids[0]) void store.open(ids[0]).catch(() => {});
    if (kind === "delete" && !confirm && !settings.confirmDelete) remove(ids);
    else setLayer({ kind, ids, anchor });
  }
  function content(current: Layer) {
    const { kind, ids, anchor } = current;
    const task = store.get().tasks.get(ids[0] ?? "");
    if (!task) return null;
    const { taskId } = task;
    const group = (groupId: string | null, name?: string, create = false) => {
      void run(async () => {
        const id = order();
        const tasks = resolve(ids);
        if (create && groupId && name) await command(engine, { type: "save_group", groupId, name });
        const { done, failed, error } = await batch(tasks, (t) =>
          command(engine, {
            type: "set_group",
            taskId: t.taskId,
            groupId,
            expectedRevision: t.sidebarRevision ?? 0,
          }),
        );
        if (done.length) complete(failed.map((t) => t.taskId));
        const notice = error ?? (name ? text.moved(name) : text.removedGroup);
        if (done.length)
          offerUndo(
            notice,
            async () => {
              const restored = await batch(done, (t) =>
                inverse(engine, t, {
                  type: "set_group",
                  taskId: t.taskId,
                  groupId: t.groupId ?? null,
                }),
              );
              toast(restored.error ?? text.undoneBox);
            },
            id,
          );
        else toast(notice);
        if (!error && groupId && settings.sidebar.group !== "group") {
          if (!(await save({ sidebar: { ...settings.sidebar, group: "group" } }))) return;
        }
      });
    };
    if (kind === "group") return <GroupDialog busy={busy} ids={ids} close={close} group={group} />;
    if (kind === "date")
      return (
        <DateDialog
          busy={busy}
          close={close}
          confirm={(wakeAt) => move(ids, { box: "snoozed", wakeAt })}
        />
      );
    if (kind === "delete")
      return (
        <Dialog
          title={
            ids.length === 1
              ? text.deleteOne(task.title || text.untitled)
              : text.deleteMany(ids.length)
          }
          body={text.deleteBody}
          icon="trash"
          danger
          confirm={text.delete}
          busy={busy}
          onClose={close}
          onConfirm={() => remove(ids)}
        />
      );
    if (kind === "rename")
      return (
        <RenameDialog
          task={task}
          busy={busy}
          close={close}
          confirm={(title) =>
            void run(async () => {
              const id = order();
              await command(engine, {
                type: "rename",
                taskId,
                title,
                expectedRevision: task.sidebarRevision ?? 0,
              });
              if (task.title)
                offerUndo(
                  text.renamed,
                  () => inverse(engine, task, { type: "rename", taskId, title: task.title }),
                  id,
                );
              close();
            })
          }
        />
      );
    const next = (kind: Menu | Form) => () => open(kind, ids, anchor);
    const item = (icon: IconName, label: string, click: () => void, sub = false) => (
      <button
        type="button"
        className={icon === "trash" ? "mi rd" : "mi"}
        disabled={busy}
        onClick={click}
      >
        <Icon name={icon} />
        {label}
        {sub && (
          <span className="v">
            <Icon name="cr" size="xs" />
          </span>
        )}
        {label === text.inside && (
          <span className="v">{keys.map.find && <Key>{keys.keys("find").join(" ")}</Key>}</span>
        )}
      </button>
    );
    const back = (name: string) => (
      <>
        {item("cl", name, next(ids.length > 1 ? "bulk" : "context"))}
        <div className="sep" />
      </>
    );
    const action = (fn: () => Promise<void> | void, fallback?: string) => () =>
      void run(async () => {
        await fn();
        close();
      }, fallback);
    const board = settings.board;
    const inBoard = board.taskIds.includes(taskId);
    const openIn = (mode: "editor" | "folder") =>
      action(async () => {
        await client.shell.openFile({ projectDir: task.workDir, path: "", with: mode });
      }, text.noAccess);
    return (
      <Popover
        width={kind === "bulk" ? 190 : 220}
        label={text.more}
        anchor={anchor}
        onClose={() => {
          if (!busy) close();
        }}
      >
        <MenuItems key={kind} label={text.manage}>
          {busy && (
            <div className="lab f" role="status">
              <Spinner />
              {text.workingNow}
            </div>
          )}
          {kind === "bulk" && (
            <>
              {item("clock", text.remind, next("later"), true)}
              {item("list", text.moveGroup, next("group"))}
              {item(
                "eye",
                text.read,
                () =>
                  void run(async () => {
                    const id = order();
                    const { done, failed, error } = await batch(resolve(ids), (t) =>
                      command(engine, {
                        type: "mark_read",
                        taskId: t.taskId,
                        unread: false,
                        expectedRevision: t.sidebarRevision ?? 0,
                      }),
                    );
                    if (done.length) complete(failed.map((t) => t.taskId));
                    if (done.length)
                      offerUndo(
                        error ?? text.marked,
                        async () => {
                          const result = await batch(done, (t) =>
                            inverse(engine, t, {
                              type: "mark_read",
                              taskId: t.taskId,
                              unread: t.unread,
                            }),
                          );
                          toast(result.error ?? text.undoneBox);
                        },
                        id,
                      );
                    else if (error) toast(error);
                  }),
              )}
              <div className="sep" />
              {item("trash", text.delete, next("delete"))}
            </>
          )}
          {kind === "context" && (
            <>
              {item(
                "pin",
                task.pinned ? text.unpin : text.pinned,
                action(async () => {
                  const id = order();
                  await command(engine, {
                    type: "pin",
                    taskId,
                    pinned: !task.pinned,
                    expectedRevision: task.sidebarRevision ?? 0,
                  });
                  offerUndo(
                    task.pinned ? text.unpinned : text.didPin,
                    () =>
                      inverse(engine, task, {
                        type: "pin",
                        taskId,
                        pinned: task.pinned,
                        pinnedAt: task.pinned ? (task.pinnedAt ?? task.updatedAt) : undefined,
                      }),
                    id,
                  );
                }),
              )}
              {task.box !== "active" ? (
                item("undo", text.restore, () => move(ids, { box: "active" }))
              ) : (
                <>
                  {item("check", text.settle, () => move(ids, { box: "settled" }))}
                  {item("clock", text.remind, next("later"), true)}
                </>
              )}
              {oldest &&
                task.box !== "archived" &&
                item(
                  "msg",
                  oldest.uncertain ? text.confirmQueue : text.firstQueued,
                  action(async () => {
                    if (oldest.uncertain) {
                      go({ page: "task", taskId });
                      return;
                    }
                    await command(engine, { type: "send_queued", taskId, queueId: oldest.queueId });
                  }),
                )}
              {currentDraft &&
                writing &&
                !writing.editing &&
                !!(writing.text || writing.parts.length) &&
                item(
                  "x",
                  text.discardDraft,
                  action(() => {
                    const undo = currentDraft.discard();
                    if (undo) offerUndo(text.discarded, undo);
                  }),
                )}
              {item("list", text.manage, next("manage"), true)}
              {item("ext", text.openFolder, next("open"), true)}
              {task.scheduleId &&
                item("clock", viewSchedule, () => {
                  close();
                  go({ page: "auto", editId: task.scheduleId });
                })}
              {onSaveTool &&
                task.state === "completed" &&
                item(
                  "spark",
                  text.saveTool,
                  action(() => onSaveTool(task), text.toolReadFailed),
                )}
              <div className="sep" />
              {workspaceReady(task) &&
                task.box !== "archived" &&
                store.get().agents.get(task.agentId)?.status.capabilities.readOnly &&
                item("msg", text.askSide, () => {
                  close();
                  go({ page: "task", taskId, panel: "side" });
                })}
              {item(
                "fork",
                text.branch,
                action(() => branch(engine, task), text.branchFailed),
              )}
              {item("search", text.inside, () => {
                close();
                go({ page: "task", taskId, find: true });
              })}
              <div className="sep" />
              {item("trash", text.delete, next("delete"))}
            </>
          )}
          {kind === "manage" && (
            <>
              {back(text.manage)}
              {item("pen", text.rename, next("rename"))}
              {item("list", text.moveGroup, next("group"))}
              {item(
                "c2",
                inBoard ? text.offBoard : text.toBoard,
                () =>
                  void run(async () => {
                    const taskIds = inBoard
                      ? board.taskIds.filter((id) => id !== taskId)
                      : [...board.taskIds, taskId];
                    if (await save({ board: { ...board, taskIds, arranged: true } })) close();
                  }),
              )}
              {item(
                "msg",
                task.unread ? text.read : text.unread,
                action(async () => {
                  const id = order();
                  await command(engine, {
                    type: "mark_read",
                    taskId,
                    unread: !task.unread,
                    expectedRevision: task.sidebarRevision ?? 0,
                  });
                  offerUndo(
                    text.marked,
                    () => inverse(engine, task, { type: "mark_read", taskId, unread: task.unread }),
                    id,
                  );
                }),
              )}
              {item("box", text.archive, () => move(ids, { box: "archived" }))}
            </>
          )}
          {kind === "open" && (
            <>
              {back(text.openFolder)}
              {item("term", text.editor, openIn("editor"))}
              {item("folder", mac ? text.finder : text.explorer, openIn("folder"))}
              {item("term", text.terminal, () => {
                close();
                go({ page: "task", taskId, panel: "terminal" });
              })}
            </>
          )}
          {kind === "later" && (
            <>
              {back(text.remind)}
              {(Object.keys(text.times) as Preset[]).map((k) => (
                <button
                  type="button"
                  key={k}
                  className="mi"
                  disabled={busy || (k === "tonight" && new Date().getHours() >= 20)}
                  onClick={() => move(ids, snooze(k))}
                >
                  {text.times[k]}
                </button>
              ))}
              <div className="sep" />
              {item("clock", text.custom, next("date"))}
            </>
          )}
        </MenuItems>
      </Popover>
    );
  }
  return { open, move, layer: layer && content(layer), busy };
}

type Common = { busy: boolean; close: () => void };
function RenameDialog({
  task,
  busy,
  close,
  confirm,
}: Common & { task: Task; confirm: (title: string) => void }) {
  const [value, setValue] = useState(task.title);
  const send = () => {
    if (value.trim() && !busy) confirm(value.trim());
  };
  return (
    <Dialog
      title={text.rename}
      busy={busy}
      onClose={close}
      confirm={text.renamed}
      disabled={!value.trim()}
      onConfirm={send}
    >
      <div className="note">
        <input
          aria-label={text.name}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !composing(e.nativeEvent)) send();
          }}
        />
      </div>
    </Dialog>
  );
}
function DateDialog({ busy, close, confirm }: Common & { confirm: (at: number) => void }) {
  const [value, setValue] = useState("");
  const at = new Date(value).getTime();
  const valid = at > Date.now();
  return (
    <Dialog
      title={text.custom}
      busy={busy}
      onClose={close}
      confirm={text.confirm}
      disabled={!valid}
      onConfirm={() => confirm(at)}
    >
      <input
        className="fld"
        type="datetime-local"
        aria-label={text.schedule}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {value && !valid && <span className="rd">{text.future}</span>}
    </Dialog>
  );
}
function GroupDialog({
  ids,
  busy,
  close,
  group,
}: Common & {
  ids: string[];
  group: (id: string | null, name?: string, create?: boolean) => void;
}) {
  const [value, setValue] = useState("");
  const groups = useApp((s) => s.groups);
  const tasks = useApp((s) => s.tasks);
  const counts = new Map<string, number>();
  for (const t of tasks.values())
    if (!t.delegate && t.groupId) counts.set(t.groupId, (counts.get(t.groupId) ?? 0) + 1);
  const create = () => {
    const name = value.trim();
    if (!name || busy) return;
    const existing = [...groups.values()].find((g) => g.name === name);
    group(existing?.groupId ?? crypto.randomUUID(), name, !existing);
  };
  return (
    <Dialog title={text.whichGroup} busy={busy} onClose={close}>
      <div className="oc-groups">
        {[...groups.values()].map((g) => (
          <button
            key={g.groupId}
            type="button"
            className="pk"
            disabled={busy}
            onClick={() => group(g.groupId, g.name)}
          >
            <Icon name="list" />
            <b className="el">{g.name}</b>
            <span className="sp" />
            <span className="k3 n">{counts.get(g.groupId) ?? 0}</span>
          </button>
        ))}
        {ids.some((id) => tasks.get(id)?.groupId) && (
          <button type="button" className="pk" disabled={busy} onClick={() => group(null)}>
            <Icon name="x" />
            {text.removeGroup}
          </button>
        )}
      </div>
      <div className="note">
        <input
          placeholder={text.newGroup}
          aria-label={text.newGroup}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !composing(e.nativeEvent)) create();
          }}
        />
        <Button size="sm" kind="primary" onClick={create} disabled={!value.trim() || busy}>
          {busy ? <Spinner /> : text.createGroup}
        </Button>
      </div>
    </Dialog>
  );
}
