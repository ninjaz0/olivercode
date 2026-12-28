import type { Task } from "@olivercode/contracts";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { agentName } from "../../app/agents.ts";
import { batches, completed } from "../../app/batches.ts";
import { useClient } from "../../app/client.tsx";
import { folderName } from "../../app/list.ts";
import { currentRoute, go, type Route, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { isBusy, isWaiting } from "../../app/status.ts";
import { useApp, useStore } from "../../app/store.ts";
import { clock } from "../../app/time.ts";
import { issue } from "../../composer/model.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { repoText as repoLabels } from "../git/text.ts";
import { checkTask, copyError, type Operation, type Review } from "./copies.ts";
import { CopyProblem, type Problem, PutBack } from "./PutBack.tsx";
import { RestoreCopy } from "./RestoreCopy.tsx";
import { visible } from "./schema.ts";
import { t, copyText as w } from "./text.ts";
import "./copies.css";

interface Actions {
  busy: boolean;
  start: (task: Task, action: Operation) => void;
}
const Context = createContext<Actions | null>(null);
function useActions() {
  const actions = useContext(Context);
  if (!actions) throw new Error("missing_copy_provider");
  return actions;
}

export default function CopyProvider({ children }: { children: ReactNode }) {
  const { engine } = useClient();
  const store = useStore();
  const toast = useToast();
  const [review, show] = useState<Review>();
  const [problem, report] = useState<Problem>();
  const [busy, pending] = useState(false);
  const lock = useRef(false);
  const close = () => {
    if (!lock.current) {
      show(undefined);
      report(undefined);
    }
  };
  async function run(action: Operation, job: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    pending(true);
    try {
      await job();
    } catch (e) {
      show(undefined);
      report({ title: action === "undo" ? w.undo : w.put, message: copyError(e) });
    } finally {
      lock.current = false;
      pending(false);
    }
  }
  async function apply(input: Review, paths: string[], overwrite: string[]) {
    const { action, task, preview } = input;
    const undo = action === "undo";
    const { taskId, batchId } = task;
    const state = store.get();
    checkTask(state, task, action);
    const group = batchId ? batches(state.tasks).get(batchId) : undefined;
    if (action === "pick" && !group?.picking) throw new Error("changed");
    const peers =
      action === "pick" && group ? group.members.filter((t) => t.taskId !== taskId) : [];
    const putBackId = task.workspace.kind === "copy" ? task.workspace.lastPutBack?.id : undefined;
    const pick =
      action === "pick" && batchId
        ? {
            batchId,
            peers: peers.map(({ taskId, turnId, updatedAt }) => ({ taskId, turnId, updatedAt })),
          }
        : undefined;
    const external =
      task.workspace.kind === "copy"
        ? (task.workspace.repositories?.filter((r) => r.external) ?? [])
        : [];
    if (!undo && external.length) {
      const results: string[] = [];
      const destinations = [...external.map((r) => r.path), ""];
      for (const repository of destinations) {
        const prefix = repository ? `${repository}/` : "";
        const take = (values: string[]) =>
          values
            .filter((x) =>
              prefix ? x.startsWith(prefix) : !external.some((r) => x.startsWith(`${r.path}/`)),
            )
            .map((x) => x.slice(prefix.length));
        const chosen = take(paths);
        if (!chosen.length) continue;
        const label = repository || folderName(task.projectDir);
        try {
          const result = await issue(engine, {
            type: "put_back",
            taskId,
            repository: repository || undefined,
            paths: chosen,
            overwrite: take(overwrite),
          });
          results.push(
            `${label} · ${result.status === "done" ? repoLabels.restored : w.lateConflict}`,
          );
        } catch (e) {
          results.push(`${label} · ${copyError(e)}`);
        }
      }
      show(undefined);
      toast(results.join("，"));
      return;
    }
    const receipt = await issue(
      engine,
      undo
        ? { type: "undo_put_back", taskId, overwrite, putBackId }
        : { type: "put_back", taskId, paths, overwrite, pick },
    );
    if (receipt.status === "conflict") {
      if (!receipt.conflicts?.length) throw new Error("changed");
      // The engine can report the old name of a rename. The user's decision
      // applies to both names and put_back expects the new one.
      const conflicts = new Set<string>();
      for (const path of receipt.conflicts) {
        const name = undo
          ? path
          : preview.files.find((f) => f.change.path === path || f.change.oldPath === path)?.change
              .path;
        if (!name || (!undo && !paths.includes(name))) throw new Error("changed");
        if (overwrite.includes(name)) throw new Error("unsafe_path");
        conflicts.add(name);
      }
      show({ ...input, selection: paths, conflicts: [...conflicts] });
      return;
    }
    if (receipt.status !== "done") throw new Error(receipt.status);
    show(undefined);
    const record = receipt.putBack;
    if (undo) {
      if (
        record?.settled.length &&
        record.batchId &&
        batches(store.get().tasks).has(record.batchId)
      )
        go({ page: "batch", batchId: record.batchId });
      return toast(w.returned);
    }
    if (!record) return toast(w.noChange);
    if (pick) go({ page: "task", taskId });
    const success = w.placed(visible(folderName(task.projectDir)));
    const message = pick
      ? `${visible(agentName(task.agentId))} 的${success}，${w.settled(record.settled.length)}`
      : success;
    if (record.unchangedPeers.length)
      report({
        title: w.failedSettle,
        message: w.peersChanged,
        remaining: peers.filter((p) => record.unchangedPeers.includes(p.taskId)),
      });
    toast({
      text: record.partial ? `${message}，${w.remaining}` : message,
      action: {
        label: w.undo,
        run: () => {
          const current = store.get().tasks.get(taskId);
          if (current?.workspace.kind !== "copy" || current.workspace.lastPutBack?.id !== record.id)
            return toast(w.changed);
          start(current, "undo");
        },
      },
    });
  }
  function start(task: Task, action: Operation) {
    const route = currentRoute();
    void run(action, async () => {
      const current = checkTask(store.get(), task, action);
      if (action === "undo") {
        await apply(
          {
            task: current,
            action,
            preview: { type: "put_back_preview", files: [], skipped: [] },
            conflicts: [],
          },
          [],
          [],
        );
        return;
      }
      const preview = await engine.request({ type: "put_back_preview", taskId: task.taskId });
      if (route !== currentRoute()) return;
      if (preview.type !== "put_back_preview") throw new Error("invalid_response");
      if (current.workspace.kind === "copy") {
        for (const m of current.workspace.repositories ?? []) {
          if (!m.external) continue;
          const extra = await engine.request({
            type: "put_back_preview",
            taskId: task.taskId,
            repository: m.path,
          });
          if (extra.type !== "put_back_preview" || route !== currentRoute()) return;
          for (const f of extra.files) {
            const c = f.change;
            preview.files.push({
              ...f,
              change: {
                ...c,
                path: `${m.path}/${c.path}`,
                oldPath: c.oldPath ? `${m.path}/${c.oldPath}` : undefined,
              },
            });
          }
          for (const s of extra.skipped)
            preview.skipped.push({ ...s, path: `${m.path}/${s.path}` });
        }
      }
      const files = preview.files.filter((f) => !f.same);
      if (!files.length && !preview.skipped.length) return toast(w.noChange);
      const input: Review = { task: current, action, preview, conflicts: [] };
      if (
        action === "pick" &&
        files.length &&
        !files.some((f) => f.conflict) &&
        !preview.skipped.length
      ) {
        await apply(
          input,
          preview.files.map((f) => f.change.path),
          [],
        );
      } else show(input);
    });
  }
  const route = useRoute();
  const ready = useApp((s) => s.ready);
  const opened = useRef<Route>(undefined);
  const open = useEffectEvent((task: Task) => start(task, "put"));
  useEffect(() => {
    if (!ready || route.page !== "task" || route.open !== "putBack" || opened.current === route)
      return;
    opened.current = route;
    const task = store.get().tasks.get(route.taskId);
    if (task) open(task);
  }, [ready, route, store]);
  return (
    <Context.Provider value={{ busy, start }}>
      {children}
      {review && (
        <PutBack
          key={JSON.stringify([review.action, review.conflicts, review.selection])}
          review={review}
          busy={busy}
          close={close}
          confirm={(paths, overwrite) =>
            void run(review.action, () => apply(review, paths, overwrite))
          }
        />
      )}
      {problem && <CopyProblem problem={problem} busy={busy} close={close} />}
    </Context.Provider>
  );
}

export function PickButton({ task }: { task: Task }) {
  const { busy, start } = useActions();
  return (
    <Button kind="primary" size="sm" disabled={busy} onClick={() => start(task, "pick")}>
      {w.pick}
    </Button>
  );
}
export function canPut(task: Task) {
  return (
    completed(task) && task.workspace.kind === "copy" && task.workspace.putBackAt === undefined
  );
}
export function CopyControl({
  task,
  where,
}: {
  task: Task;
  where: "end" | "foot" | "status" | "removed";
}) {
  const { busy, start } = useActions();
  const { settings } = useSettings();
  const { workspace } = task;
  if (workspace.kind !== "copy" || task.sideOf || task.delegate?.copy === false) return null;
  const undo = workspace.canUndoPutBack && !isBusy(task) && !isWaiting(task);
  const placed = workspace.putBackAt;
  const can = canPut(task);
  const record = workspace.lastPutBack;
  const back = undo && (
    <Button
      kind={where === "status" ? "outline" : undefined}
      size="sm"
      disabled={busy}
      onClick={() => start(task, "undo")}
    >
      {where === "status" && <Icon name="undo" size="xs" />}
      {w.undo}
    </Button>
  );
  if (where === "removed")
    return (
      <>
        {back}
        <RestoreCopy task={task} disabled={busy} />
      </>
    );
  if (workspace.state !== "ready") return null;
  const put = can && (
    <Button
      kind={where === "end" ? "primary" : undefined}
      size="sm"
      disabled={busy}
      onClick={() => start(task, "put")}
    >
      {where === "end" ? w.put : w.short}
    </Button>
  );
  if (where === "end") return put;
  const name = visible(folderName(task.projectDir));
  const time = placed !== undefined ? clock(placed, settings.clock) : undefined;
  const changed = record?.partial ? w.remaining : w.again;
  if (where === "foot")
    return (
      <>
        {workspace.recoveredRepositories?.map((path) => (
          <details className="t12 am" key={path}>
            <summary>{repoLabels.recovered}</summary>
            <div className="path m">{visible(path)}</div>
          </details>
        ))}
        <div className="f oc-copy-foot">
          <span className={time ? "gr" : "k3"}>
            <Icon name={time ? "check" : "fork"} size="s" />
          </span>
          <span
            className="k2 el"
            title={[
              visible(task.projectDir),
              ...(workspace.leftOut.length
                ? [repoLabels.leftOut + visible(workspace.leftOut.join("、"))]
                : []),
            ].join("\n")}
          >
            {time ? w.at(time) : workspace.canUndoPutBack ? changed : w.unchanged}
          </span>
          <span className="sp" />
          {back}
          {put}
        </div>
      </>
    );
  if (!time && !undo) return null;
  return (
    <div className="ln oc-copy-result">
      <span className={time ? "gr" : "am"}>
        <Icon name="folder" />
      </span>
      <b className="el" title={visible(task.projectDir)}>
        {time ? w.placed(name) : changed}
        {!time && record?.partial && `，${t.filesCount(record.written)}`}
      </b>
      {time && (
        <span className="k3 n">
          {time}
          {record && `，${t.filesCount(record.written)}`}
        </span>
      )}
      <span className="sp" />
      {back}
    </div>
  );
}
