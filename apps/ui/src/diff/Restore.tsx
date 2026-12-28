import type { Project, Receipt, Task } from "@olivercode/contracts";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { isBusy } from "../app/status.ts";
import { useApp, useTaskDetail } from "../app/store.ts";
import { clock } from "../app/time.ts";
import { Button, Icon, LineCount, Spinner } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { visiblePath } from "./display.ts";
import {
  canSelect,
  confirmConflict,
  conflicts,
  defaults,
  type Preview,
  type Restore,
  readPreview,
  sessionFor,
  skips,
  undoSelection,
} from "./restore.ts";
import { Check, FileName, Skipped, Tag } from "./shared.tsx";
import { text } from "./text.ts";
import "./restore.css";

type Done = (receipt: Receipt) => void;
export interface RestoreDialogProps {
  task: Task;
  turnId?: string;
  onClose: () => void;
  onDone?: Done;
}
export interface UndoDialogProps extends RestoreDialogProps {
  path?: string;
}
export function useRestoreStatus(projectDir: string) {
  const { engine } = useClient();
  const session = sessionFor(engine, projectDir);
  const state = useSyncExternalStore(session.subscribe, session.get);
  const project = useApp((s) => s.projects.get(projectDir));
  const pending = !!project?.recoveryPending;
  const running = !!state && state.status !== "finished";
  const [confirmed, setConfirmed] = useState<Project>();
  // The terminal receipt may be published just before the engine clears
  // recoveryPending in its finally block. Don't offer recovery during that gap.
  useEffect(() => {
    if (!state || running || !project?.recoveryPending) return;
    const id = setTimeout(() => setConfirmed(project), 200);
    return () => clearTimeout(id);
  }, [project, running, state]);
  return {
    state,
    running,
    blocked: running || pending,
    recovery: pending && !running && (!state || confirmed === project),
    send: session.send,
  };
}

function useAction(projectDir: string, onDone?: Done) {
  const status = useRestoreStatus(projectDir);
  const toast = useToast();
  const [command, setCommand] = useState<Restore>();
  const receipt = status.state?.command === command ? status.state?.receipt : undefined;
  const done = useEffectEvent((r: Receipt) => {
    toast(
      command?.type === "recover"
        ? text.recovered
        : command?.type === "redo"
          ? text.restored
          : command?.paths
            ? text.undoneCount(command.paths.length)
            : text.undone,
    );
    onDone?.(r);
  });
  useEffect(() => {
    if (receipt?.status === "done") {
      setCommand(undefined);
      done(receipt);
    }
  }, [receipt]);
  function send(next: Restore | undefined) {
    if (next && status.send(next)) setCommand(next);
  }
  const waiting = status.running && status.state && (
    <div className="oc-reading" role="status">
      {status.state.status === "unknown" ? (
        <>
          {text.unknown}
          <Button size="sm" onClick={() => status.state && status.send(status.state.command)}>
            {text.check}
          </Button>
        </>
      ) : (
        <>
          <Spinner />
          {text.waiting}
        </>
      )}
    </div>
  );
  return { ...status, send, command, receipt, waiting };
}

function Options({
  cwd,
  backedUpAt,
  preview,
  selected,
  toggle,
  mixed,
  setMixed,
}: {
  cwd: string;
  backedUpAt?: number;
  preview: Preview;
  selected: Set<string>;
  toggle: (path: string) => void;
  mixed: boolean;
  setMixed: (value: boolean) => void;
}) {
  const { settings } = useSettings();
  return (
    <>
      <p>
        {text.undoHint(backedUpAt === undefined ? undefined : clock(backedUpAt, settings.clock))}
      </p>
      <div className="oc-options">
        {preview.files.map((file) => {
          const change = preview.changes.get(file.path);
          const checked = selected.has(file.path);
          const label = (
            <>
              <FileName file={file} cwd={cwd} full />
              <span className="sp" />
            </>
          );
          if (!canSelect(file) || !change)
            return (
              <div key={file.path} className="pk k2">
                {label}
                <span className="t12">
                  {text.skipped[file.undone ? "already_undone" : (file.reason ?? "unavailable")]}
                </span>
              </div>
            );
          return (
            <Check key={file.path} checked={checked} onChange={() => toggle(file.path)}>
              {label}
              {file.modified ? (
                <span className={checked ? "t12 rd" : "t12 am"}>
                  {checked ? text.overwrites : text.modified}
                </span>
              ) : change.additions || change.deletions ? (
                <LineCount added={change.additions ?? 0} removed={change.deletions ?? 0} />
              ) : (
                <Tag kind={change.kind} />
              )}
            </Check>
          );
        })}
        {!preview.files.some(canSelect) && <p>{text.noUndo}</p>}
        <Skipped files={preview.skipped} cwd={cwd} />
      </div>
      <p className="t12">{text.excluded}</p>
      {preview.mixed && (
        <div className="oc-risk">
          <b>{text.mixed}</b>
          <Check checked={mixed} onChange={() => setMixed(!mixed)}>
            {text.mixedConfirm}
          </Check>
        </div>
      )}
    </>
  );
}

function RestoreSheet({
  task,
  turnId = task.turnId,
  path,
  onClose,
  onDone,
  redo,
}: UndoDialogProps & { redo: boolean }) {
  const { engine } = useClient();
  const { taskId, projectDir } = task;
  const stopCommands = !redo && !!task.backgroundCommands?.length;
  const turn = useTaskDetail(taskId)?.turns.find((t) => t.turnId === turnId);
  const [preview, setPreview] = useState<Preview | null>();
  const [selected, setSelected] = useState(new Set<string>());
  const [mixed, setMixed] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const action = useAction(projectDir, (r) => {
    onClose();
    onDone?.(r);
  });
  const { command, receipt, blocked, send, waiting } = action;
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The submit button disappears while waiting and when a conflict arrives.
    if (command && document.activeElement === document.body)
      actions.current?.querySelector("button")?.focus();
  }, [command]);
  useEffect(() => {
    if (redo || preview !== undefined) return;
    let stale = false;
    setMixed(false);
    void readPreview(engine, taskId, turnId, path).then(
      (data) => {
        if (stale) return;
        setPreview(data);
        setSelected(defaults(data.files));
      },
      () => {
        if (!stale) setPreview(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [engine, taskId, turnId, path, redo, preview]);
  const data = preview && {
    ...preview,
    mixed: preview.mixed || !!turn?.mayIncludeUserChanges,
    skipped: skips(preview.skipped, turn?.skipped ?? []),
  };
  const conflict = receipt?.status === "conflict" && command;
  const paths = conflict && conflicts(conflict, receipt, data ?? undefined);
  const title = conflict
    ? text.conflict
    : redo
      ? text.redoTitle
      : path
        ? text.undoOneTitle
        : text.undoTitle;
  const failed =
    receipt?.status === "failed" || receipt?.status === "interrupted" || (conflict && !paths);
  const ready = conflict
    ? paths && overwrite
    : redo || (data && selected.size && (!data.mixed || mixed));
  function submit() {
    if (!ready || blocked) return;
    if (conflict) {
      setOverwrite(false);
      send(confirmConflict(conflict, receipt, data ?? undefined));
    } else if (redo) send({ type: "redo", taskId, turnId, commandId: crypto.randomUUID() });
    else if (data) {
      const selection = undoSelection(taskId, turnId, data, selected, mixed);
      if (selection && stopCommands) selection.stopCommands = true;
      send(selection);
    }
  }
  function toggle(path: string) {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setSelected(next);
    setMixed(false);
  }
  return (
    <Sheet className="oc-restore" label={title} onClose={onClose}>
      <span className="av lg">
        <Icon name={redo ? "redo" : "undo"} size="l" />
      </span>
      <h3>{title}</h3>
      {waiting ||
        (failed ? (
          <>
            <p role="alert">
              {conflict
                ? text.unsafe
                : receipt?.status === "interrupted"
                  ? text.interrupted
                  : text.failed}
            </p>
            {conflict &&
              receipt.conflicts?.map((p) => (
                <div className="pk" key={p}>
                  <FileName full file={{ path: p }} cwd={task.workDir} />
                </div>
              ))}
          </>
        ) : conflict && paths ? (
          <>
            <p>{text.conflictHint}</p>
            <div className="oc-options oc-risk">
              {paths.map((p) => (
                <div className="pk" key={p}>
                  <FileName full file={{ path: p }} cwd={task.workDir} />
                </div>
              ))}
            </div>
            <Check checked={overwrite} onChange={() => setOverwrite((v) => !v)}>
              {text.overwriteConfirm}
            </Check>
          </>
        ) : redo ? (
          <p>{text.redoHint}</p>
        ) : data ? (
          <Options
            cwd={task.workDir}
            backedUpAt={turn?.backedUpAt}
            preview={data}
            selected={selected}
            toggle={toggle}
            mixed={mixed}
            setMixed={setMixed}
          />
        ) : data === null ? (
          <p role="alert">{text.previewFailed}</p>
        ) : (
          <p role="status">
            <Spinner /> {text.preview}
          </p>
        ))}
      {stopCommands && !waiting && (
        <p role="alert">后台命令还在运行，可能会把撤回的文件重新写回来。</p>
      )}
      {!waiting && (blocked || isBusy(task) || task.folderMissing) && (
        <p role="alert">{text.busy}</p>
      )}
      <div className="bs" ref={actions}>
        <Button size="lg" onClick={onClose}>
          {waiting || failed ? text.close : text.cancel}
        </Button>
        {!waiting &&
          !failed &&
          (data === null ? (
            <Button size="lg" onClick={() => setPreview(undefined)}>
              {text.retry}
            </Button>
          ) : (
            <Button
              size="lg"
              kind={conflict ? "danger" : "primary"}
              disabled={!ready || blocked || isBusy(task) || task.folderMissing}
              onClick={submit}
            >
              {conflict
                ? redo
                  ? text.overwriteRedo
                  : text.overwriteUndo
                : stopCommands
                  ? "先停掉再撤回"
                  : redo
                    ? text.redo
                    : selected.size
                      ? text.undoCount(selected.size)
                      : text.undo}
            </Button>
          ))}
      </div>
    </Sheet>
  );
}

export function UndoDialog(props: UndoDialogProps) {
  return (
    <RestoreSheet
      key={JSON.stringify([props.task.taskId, props.turnId ?? props.task.turnId, props.path])}
      {...props}
      redo={false}
    />
  );
}
export function RedoDialog(props: RestoreDialogProps) {
  return (
    <RestoreSheet
      key={JSON.stringify([props.task.taskId, props.turnId ?? props.task.turnId])}
      {...props}
      redo
    />
  );
}
export function RedoButton({ task, turnId, onDone }: Omit<RestoreDialogProps, "onClose">) {
  const [open, setOpen] = useState(false);
  const { blocked } = useRestoreStatus(task.projectDir);
  return (
    <>
      <Button
        size="sm"
        kind="outline"
        disabled={blocked || isBusy(task) || task.folderMissing}
        onClick={() => setOpen(true)}
      >
        <Icon name="redo" size="s" />
        {text.redo}
      </Button>
      {open && (
        <RedoDialog task={task} turnId={turnId} onDone={onDone} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

export function RecoveryBanner({ projectDir, onDone }: { projectDir: string; onDone?: Done }) {
  const { send, receipt, waiting, recovery } = useAction(projectDir, onDone);
  if (waiting) return waiting;
  if (!recovery) return null;
  function recover(direction: "finish" | "rollback") {
    send({ type: "recover", projectDir, direction, commandId: crypto.randomUUID() });
  }
  return (
    <div className="ln w oc-recovery">
      <Icon name="undo" />
      <div className="oc-path">
        <b>{text.recoverTitle}</b> <bdi className="k2">{visiblePath(projectDir)}</bdi>
        {receipt && receipt.status !== "done" && <div role="alert">{text.recoveryFailed}</div>}
      </div>
      <span className="sp" />
      <Button onClick={() => recover("rollback")}>{text.rollback}</Button>
      <Button kind="primary" onClick={() => recover("finish")}>
        {text.finish}
      </Button>
    </div>
  );
}
