import type { Task } from "@olivercode/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { TrustFolder, trust } from "../composer/Composer.tsx";
import { draftFor } from "../composer/draft.ts";
import { Move, moveWords } from "../computers/Move.tsx";
import { useComputers } from "../computers/state.tsx";
import { Button, Icon, Key, Spinner } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { type Anchor, Popover, useToast } from "../kit/overlay.tsx";
import { viewSchedule } from "../pages/auto/shared/text.ts";
import { taskTools } from "../pages/settings/tools/model.ts";
import { w as connectWords } from "../pages/settings/tools/text.ts";
import { workspaceReady } from "../pages/task/side.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { retitle } from "../writing/retitle.ts";
import { w as titleWords } from "../writing/text.ts";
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
import { pathKey } from "./list.ts";
import { useLinksMenu } from "./organize/copy.ts";
import { useAttachments } from "./organize/gestures.ts";
import { defaults } from "./organize/model.ts";
import { moveWithUndo } from "./organize/move.ts";
import { o } from "./organize/text.ts";
import { detach, isAway, owner, useAway } from "./ownership.ts";
import { currentRoute, go } from "./route.ts";
import { useSettings } from "./settings.tsx";
import { composing, MenuItems, useOperation, useSave } from "./shared.tsx";

import { useApp, useStore } from "./store.ts";
import { alongside } from "./tabs/companion.ts";
import { branch } from "./taskActions.ts";
import { text } from "./text.ts";
import { order } from "./undo.ts";
import { apply, flow, query, type Result } from "./workflows.ts";

const emptyAnchor = { left: 0, right: 0, top: 0, bottom: 0 };
type Menu = "context" | "copy" | "manage" | "open" | "later" | "bulk";
type Form = "transfer" | "unpin" | "archive" | "rename" | "group" | "delete" | "date" | "move";
type Layer = { kind: Menu | Form; ids: string[]; anchor: Anchor; target?: string };
export type SaveTool = (task: Task) => void | Promise<void>;
export type OfferUndo = (message: string, undo: () => Promise<void>, id?: number) => void;
type Callbacks = {
  offerUndo: OfferUndo;
  onSaveTool?: SaveTool;
  onFinished: (ids: string[]) => void;
  mac: boolean;
  nudge?: (task: Task, up: boolean) => void;
};

export function useTaskMenu({ offerUndo, onSaveTool, onFinished, mac, nudge }: Callbacks) {
  const keys = useKeys();
  const attach = useAttachments(offerUndo);
  const { links, copy } = useLinksMenu();
  const { computers } = useComputers();
  const [layer, setLayer] = useState<Layer>();
  const { busy, run } = useOperation();
  const { settings } = useSettings();
  const client = useClient();
  const oldest = useApp((s) =>
    layer?.kind === "context" ? s.details.get(layer.ids[0] ?? "")?.queue[0] : undefined,
  );
  const away = useAway(layer?.ids[0]);
  const currentDraft =
    !away && layer?.kind === "context" && layer.ids[0] ? draftFor(client, layer.ids[0]) : undefined;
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
  function writeTitles(ids: string[]) {
    close();
    const choice = settings.textModels.title;
    if (!choice || choice.mode === "off") return toast(titleWords.chooseTitle);
    const tasks = resolve(ids);
    const id = order();
    complete([]);
    toast(titleWords.start(tasks.length));
    void retitle(engine, tasks).then(({ done, error }) => {
      if (!done.length) return toast(error || titleWords.unchanged);
      const message = error
        ? titleWords.partial(done.length, tasks.length) + error
        : titleWords.done(done.length);
      offerUndo(
        message,
        async () => {
          const result = await batch(done, (t) =>
            inverse(engine, t, { type: "rename", taskId: t.taskId, title: t.title }),
          );
          toast(result.error ?? text.undoneBox);
        },
        id,
      );
    });
  }
  function mark(ids: string[], kind: "pin" | "mark_read", value: boolean, confirmed = false) {
    if (!ids.length) return close();
    if (kind === "pin" && !value && !confirmed && settings.confirmUnpin)
      return open("unpin", ids, emptyAnchor);
    const id = order();
    void run(async () => {
      const tasks = resolve(ids).filter((t) => (kind === "pin" ? t.pinned : t.unread) !== value);
      const { done, failed, error } = await batch(tasks, (t) =>
        command(engine, {
          ...(kind === "pin"
            ? { type: "pin", pinned: value }
            : { type: "mark_read", unread: value }),
          taskId: t.taskId,
          expectedRevision: t.sidebarRevision ?? 0,
        }),
      );
      complete(failed.map((t) => t.taskId));
      if (!done.length) {
        if (error) toast(error);
        return;
      }
      offerUndo(
        error ?? (kind === "pin" ? (value ? text.didPin : text.unpinned) : text.marked),
        async () => {
          const result = await batch(done, (t) =>
            inverse(
              engine,
              t,
              kind === "pin"
                ? { type: "pin", taskId: t.taskId, pinned: t.pinned, pinnedAt: t.pinnedAt }
                : { type: "mark_read", taskId: t.taskId, unread: t.unread },
            ),
          );
          toast(result.error ?? text.undoneBox);
        },
        id,
      );
    });
  }
  const hasCommands = (ids: string[]) =>
    ids.some((id) => store.get().tasks.get(id)?.backgroundCommands?.length);
  const warning = (ids: string[], body: string) =>
    hasCommands(ids) ? `这会停止任务中仍在运行的后台命令。${body}` : body;
  function move(ids: string[], placement: Placement, confirmed = false) {
    if (placement.box === "archived" && (owner || ids.some(isAway))) return toast(o.returnFirst);
    if (
      placement.box === "archived" &&
      !confirmed &&
      (settings.confirmArchive || ids.length > 1 || hasCommands(ids))
    )
      return open("archive", ids, emptyAnchor);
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
  function open(
    kind: Menu | Form,
    ids: string[],
    anchor: Anchor,
    confirm = false,
    target?: string,
  ) {
    if (busy || !ids.length) return;
    if (["move", "delete", "archive"].includes(kind) && (owner || ids.some(isAway)))
      return toast(o.returnFirst);
    if (kind === "context" && ids[0]) void store.open(ids[0]).catch(() => {});
    if (kind === "delete" && !confirm && !settings.confirmDelete && !hasCommands(ids)) remove(ids);
    else setLayer({ kind, ids, anchor, target });
  }
  function content(current: Layer) {
    const { kind, ids, anchor } = current;
    const task = store.get().tasks.get(ids[0] ?? "");
    if (!task) return null;
    const { taskId } = task;
    if (kind === "archive" || kind === "unpin") {
      const label = kind === "archive" ? text.archive : text.unpin;
      return (
        <Dialog
          title={o.confirm(label, ids.length)}
          body={kind === "archive" ? warning(ids, o.archiveHint) : undefined}
          confirm={label}
          busy={busy}
          onClose={close}
          onConfirm={() =>
            kind === "archive"
              ? move(ids, { box: "archived" }, true)
              : mark(ids, "pin", false, true)
          }
        />
      );
    }
    const group = (groupId: string | null, name?: string, create = false) => {
      void run(async () => {
        const id = order();
        resolve(ids);
        if (create && groupId && name) await command(engine, { type: "save_group", groupId, name });
        const { receipt, warning, undo } = await moveWithUndo(engine, store.get(), {
          type: "move_tasks",
          taskIds: ids,
          groupId,
        });
        const failed = receipt.results?.filter((r) => r.error).map((r) => r.taskId) ?? [];
        if (!undo) throw new Error(receipt.results?.[0]?.error ?? "changed");
        complete(failed);
        offerUndo(
          failed.length
            ? text.partial(ids.length - failed.length, failed.length)
            : warning
              ? o.laterFailed
              : name
                ? text.moved(name)
                : text.removedGroup,
          undo,
          id,
        );
        if (!failed.length && groupId && settings.sidebar.group !== "group") {
          if (!(await save({ sidebar: { ...settings.sidebar, group: "group" } }))) return;
        }
      });
    };
    if (kind === "transfer") return <Move task={task} close={close} />;
    if (kind === "move") return <MoveDialog task={task} target={current.target} close={close} />;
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
          body={warning(ids, text.deleteBody)}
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
    const here = currentRoute();
    const prefs = settings.organizer ?? defaults;
    const board = settings.board;
    const inBoard = board.taskIds.includes(taskId);
    const openIn = (mode: "editor" | "folder") =>
      action(async () => {
        await client.shell.openFile({ projectDir: task.workDir, path: "", with: mode });
      }, text.noAccess);
    return (
      <Popover
        width={kind === "bulk" ? 190 : kind === "later" ? 284 : 220}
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
              {item("spark", titleWords.retitle, () => writeTitles(ids))}
              {item("clock", text.remind, next("later"), true)}
              {item("list", text.moveGroup, next("group"))}
              {item("eye", text.read, () => mark(ids, "mark_read", false))}
              {item("msg", text.unread, () => mark(ids, "mark_read", true))}
              {item("pin", text.pinned, () => mark(ids, "pin", true))}
              {item("pin", text.unpin, () =>
                mark(
                  ids.filter((id) => store.get().tasks.get(id)?.pinned),
                  "pin",
                  false,
                ),
              )}
              {item("undo", text.restore, () => move(ids, { box: "active" }))}
              <div className="sep" />
              {item("trash", text.delete, next("delete"))}
            </>
          )}
          {kind === "context" && (
            <>
              {item("pin", task.pinned ? text.unpin : text.pinned, () =>
                mark(ids, "pin", !task.pinned),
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
              {window.taskWindows &&
                !owner &&
                !task.delegate &&
                task.box !== "archived" &&
                item("ext", away ? o.focus : o.detach, () => {
                  close();
                  void detach(client, taskId).then((message) => {
                    if (message) toast(message);
                  });
                })}
              {!owner && here.page === "task" && here.taskId !== taskId && (
                <>
                  {item("c2", o.alongside, () => {
                    close();
                    alongside(taskId);
                  })}
                  {item("msg", o.openMain, () => {
                    close();
                    go({ page: "task", taskId });
                  })}
                </>
              )}
              {!!computers.length &&
                !owner &&
                !away &&
                !task.transfer &&
                !task.sideOf &&
                !task.delegate &&
                item("pc", moveWords.title, next("transfer"))}
              {!owner && item("list", text.manage, next("manage"), true)}
              {item("copy", o.copy, next("copy"), true)}
              {!owner && item("ext", text.openFolder, next("open"), true)}
              {workspaceReady(task) &&
                item("tool", connectWords.taskSettings, () => {
                  close();
                  if (owner && here.page === "task") go({ ...here, open: "taskTools" });
                  else taskTools(task);
                })}
              {task.scheduleId &&
                item("clock", viewSchedule, () => {
                  close();
                  go({ page: "auto", editId: task.scheduleId });
                })}
              {!owner &&
                onSaveTool &&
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
              {!owner && !away && item("trash", text.delete, next("delete"))}
            </>
          )}
          {kind === "copy" && (
            <>
              {back(o.copy)}
              {(["copyLink", "copyId", "copyPath"] as const).map((kind) => (
                <div key={kind}>
                  {item(
                    "copy",
                    o[kind],
                    action(() => copy(task, kind)),
                  )}
                </div>
              ))}
              {links
                .filter((l) => l.taskId === taskId)
                .map((link) => (
                  <div key={JSON.stringify([link.repo, link.number, link.account])}>
                    {item(
                      "merge",
                      `${o.copyPull} #${link.number}`,
                      action(() => copy(task, "copyPull", link)),
                    )}
                  </div>
                ))}
            </>
          )}
          {kind === "manage" && (
            <>
              {back(text.manage)}
              {item("pen", text.rename, next("rename"))}
              {item("spark", titleWords.retitle, () => writeTitles(ids))}
              {!away &&
                !task.delegate &&
                task.box !== "archived" &&
                item(
                  "file",
                  o.attach,
                  action(() => attach(task)),
                )}
              {!owner &&
                !task.delegate &&
                !task.folderMissing &&
                !settings.projectSettings?.[task.projectDir] &&
                item(
                  "folder",
                  o.asProject,
                  action(async () => {
                    const projectDir = task.projectDir;
                    await command(engine, { type: "save_project", projectDir, pinned: true });
                    if (
                      await save({
                        projectSettings: { ...settings.projectSettings, [projectDir]: {} },
                        sidebar: {
                          ...settings.sidebar,
                          group: "folder",
                          hiddenFolders: settings.sidebar.hiddenFolders.filter(
                            (p) => pathKey(p) !== pathKey(projectDir),
                          ),
                        },
                      })
                    )
                      toast(o.projectKept);
                  }),
                )}
              {nudge &&
                task.box === "active" &&
                settings.sidebar.group === "group" &&
                prefs.sort === "default" && (
                  <>
                    {item("up", o.up, () => {
                      close();
                      nudge(task, true);
                    })}
                    {item("cd", o.down, () => {
                      close();
                      nudge(task, false);
                    })}
                  </>
                )}
              {(task.state === "running" || task.state === "queued") &&
                item(
                  "list",
                  prefs.outside.includes(taskId) ? o.enterDoing : o.leaveDoing,
                  action(async () => {
                    const outside = prefs.outside.includes(taskId)
                      ? prefs.outside.filter((id) => id !== taskId)
                      : [...prefs.outside, taskId];
                    await save({ organizer: { ...prefs, outside } });
                  }),
                )}
              {!away &&
                task.box === "active" &&
                !task.sideOf &&
                !task.delegate &&
                item("folder", flow.move, next("move"))}
              {!task.sideOf &&
                !task.delegate &&
                item(
                  "box",
                  task.neverSettle ? flow.allow : flow.skip,
                  action(async () => {
                    await apply(engine, {
                      type: "set_auto_settle",
                      taskId,
                      enabled: !!task.neverSettle,
                    });
                    toast(task.neverSettle ? flow.allow : flow.skip);
                  }),
                )}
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
              {!away && item("box", text.archive, () => move(ids, { box: "archived" }))}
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
              <PresetTimes
                busy={busy}
                choose={(presetId) => move(ids, { box: "snoozed", presetId })}
              />
              {item("clock", text.custom, next("date"))}
            </>
          )}
        </MenuItems>
      </Popover>
    );
  }
  return { open, move, mark, layer: layer && content(layer), busy };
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
    if (!t.delegate && t.groupId && t.box !== "archived" && t.box !== "settled")
      counts.set(t.groupId, (counts.get(t.groupId) ?? 0) + 1);
  const create = () => {
    const name = value.trim();
    if (!name || busy) return;
    const existing = [...groups.values()].find((g) => g.name === name);
    group(existing?.groupId ?? crypto.randomUUID(), name, !existing);
  };
  return (
    <Dialog title={text.whichGroup} busy={busy} onClose={close}>
      <div className="oc-groups">
        {[...groups.values()]
          .filter(
            (g) =>
              counts.has(g.groupId) || ![...tasks.values()].some((t) => t.groupId === g.groupId),
          )
          .map((g) => (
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

function PresetTimes({ busy, choose }: { busy: boolean; choose: (id: string) => void }) {
  const { engine } = useClient();
  const [data, set] = useState<Result<"snooze_times"> | null>();
  useEffect(() => {
    let active = true;
    void query(engine, { type: "snooze_times" }).then(
      (r) => {
        if (active) set(r);
      },
      () => {
        if (active) set(null);
      },
    );
    return () => {
      active = false;
    };
  }, [engine]);
  if (data === null) return <div className="lab">{flow.loadTimes}</div>;
  if (!data?.times.length) return null;
  return (
    <>
      {data.times.map((t) => (
        <button
          type="button"
          key={t.presetId}
          className="mi"
          disabled={busy}
          onClick={() => choose(t.presetId)}
        >
          <span className="el" title={t.label}>
            {t.label}
          </span>
          <span className="v n">
            {new Date(t.wakeAt).toLocaleString("zh-CN", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </button>
      ))}
      <div className="sep" />
    </>
  );
}

function MoveDialog({ task, close, target }: { task: Task; close: () => void; target?: string }) {
  const client = useClient();
  const projects = useApp((s) => s.projects);
  const { run, busy } = useOperation();
  const [dir, choose] = useState(target ?? "");
  const [untrusted, setUntrusted] = useState("");
  const [source] = useState(task);
  const toast = useToast();
  const dirs = [...projects.values()].filter(
    (p) => p.trusted && !p.missing && pathKey(p.projectDir) !== pathKey(source.projectDir),
  );
  const selected = dirs.some((p) => p.projectDir === dir);
  const pick = () =>
    void run(async () => {
      const { path } = await client.shell.pickFolder({});
      if (!path) return;
      if (pathKey(path) === pathKey(source.projectDir)) return toast(flow.same);
      const existing = dirs.find((p) => pathKey(p.projectDir) === pathKey(path));
      if (existing) choose(existing.projectDir);
      else setUntrusted(path);
    });
  const send = () =>
    void run(async () => {
      if (!selected || task.turnId !== source.turnId) return toast(flow.match);
      const newTaskId = crypto.randomUUID();
      const start = currentRoute();
      const r = await apply(client.engine, {
        type: "move_task",
        taskId: source.taskId,
        turnId: source.turnId,
        projectDir: dir,
        newTaskId,
      });
      close();
      if (currentRoute() === start) go({ page: "task", taskId: r.taskId ?? newTaskId });
      toast(flow.movedTask);
    }, flow.unavailable);
  if (untrusted)
    return (
      <TrustFolder
        dir={untrusted}
        pending={busy}
        close={() => setUntrusted("")}
        confirm={() =>
          void run(async () => {
            await trust(client, untrusted);
            choose(untrusted);
            setUntrusted("");
          })
        }
      />
    );
  return (
    <Dialog
      title={flow.move}
      busy={busy}
      onClose={close}
      body={flow.moving}
      confirm={flow.moveConfirm}
      onConfirm={send}
      disabled={!selected || task.turnId !== source.turnId}
    >
      <fieldset className="oc-flow-list oc-groups oc-destinations" aria-label={flow.to}>
        {dirs.map((p) => (
          <button
            type="button"
            className="pk"
            key={p.projectDir}
            aria-pressed={dir === p.projectDir}
            title={p.projectDir}
            onClick={() => choose(p.projectDir)}
          >
            <Icon name="folder" />
            <b className="el">{p.projectDir}</b>
            <span className="sp" />
            {dir === p.projectDir && <Icon name="check" />}
          </button>
        ))}
        <button type="button" className="pk" onClick={pick}>
          <Icon name="plus" />
          {flow.picker}
        </button>
      </fieldset>
      {selected && <div className="path m oc-path">{dir}</div>}
      <p className="t12">{task.turnId === source.turnId ? flow.moveNote : flow.match}</p>
    </Dialog>
  );
}
