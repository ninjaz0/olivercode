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
import {
  checkTask,
  copyError,
  movePeers,
  type Operation,
  type Review,
  writeCount,
} from "./copies.ts";
import { CopyProblem, type Problem, PutBack } from "./PutBack.tsx";
import { pickedPeers, rememberPick } from "./picked.ts";
import { visible } from "./schema.ts";
import { t, copyText as w } from "./text.ts";
import "./copies.css";

type Journal = { task: Task; count: number; partial: boolean; peers: Task[]; pick: boolean };
interface Actions {
  busy: boolean;
  start: (task: Task, action: Operation) => void;
  last: (id: string) => Journal | undefined;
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
  const journal = useRef(new Map<string, Journal[]>());
  const last = (id: string) => journal.current.get(id)?.at(-1);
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
  async function finish(record: Journal, peers: Task[], undo: boolean) {
    const { task } = record;
    const { taskId, batchId } = task;
    const { moved, remaining, error } = await movePeers(engine, store.get, peers, undo);
    if (!undo && record.pick) {
      record.peers.push(...moved);
      const tasks = store.get().tasks;
      const chosen = tasks.get(taskId);
      if (chosen)
        rememberPick(
          chosen,
          record.peers.map((peer) => tasks.get(peer.taskId) ?? peer),
        );
    }
    if (error) {
      if (!undo && record.pick) go({ page: "task", taskId });
      report({
        title: undo ? w.failedRestore : w.failedSettle,
        message: error,
        remaining,
        retry: () => void run(undo ? "undo" : "pick", () => finish(record, remaining, undo)),
      });
      return;
    }
    report(undefined);
    if (undo) {
      if (record.pick && batchId && batches(store.get().tasks).has(batchId))
        go({ page: "batch", batchId });
      toast(record.pick && record.peers.length ? `${w.returned}，${w.restored}` : w.returned);
      return;
    }
    if (record.pick) go({ page: "task", taskId });
    const success = w.placed(visible(folderName(task.projectDir)));
    const message = record.pick
      ? `${visible(agentName(task.agentId))} 的${success}，${w.settled(record.peers.length)}`
      : success;
    toast({
      text: record.partial ? `${message}，${w.remaining}` : message,
      action: {
        label: w.undo,
        run: () => {
          const current = store.get().tasks.get(taskId);
          if (!current || record !== last(task.workDir)) return toast(w.changed);
          start(current, "undo");
        },
      },
    });
  }
  async function apply(input: Review, paths: string[], overwrite: string[]) {
    const { action, task, preview } = input;
    const undo = action === "undo";
    const { taskId, batchId, workDir } = task;
    const state = store.get();
    checkTask(state, task, action);
    const group = batchId ? batches(state.tasks).get(batchId) : undefined;
    if (action === "pick" && !group) throw new Error("changed");
    const peers =
      action === "pick" && group ? group.members.filter((t) => t.taskId !== taskId) : [];
    const receipt = await issue(
      engine,
      undo
        ? { type: "undo_put_back", taskId, overwrite }
        : { type: "put_back", taskId, paths, overwrite },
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
    const history = journal.current.get(workDir) ?? [];
    const record: Journal = {
      task,
      count: writeCount(input, paths),
      partial: preview.files.length > paths.length || preview.skipped.length > 0,
      pick: action === "pick",
      peers: [],
    };
    if (undo) {
      const previous = history.pop();
      if (!previous) {
        record.peers = pickedPeers(task, state.tasks);
        record.pick = record.peers.length > 0;
      }
      rememberPick(task, []);
      if (!history.length) journal.current.delete(workDir);
      const picked = previous ?? record;
      await finish(picked, picked.peers, true);
    } else {
      history.push(record);
      journal.current.set(workDir, history);
      await finish(record, peers, false);
    }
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
    <Context.Provider value={{ busy, start, last }}>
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
  const { busy, start, last } = useActions();
  const { settings } = useSettings();
  const { workspace } = task;
  if (workspace.kind !== "copy" || task.sideOf) return null;
  const undo = workspace.canUndoPutBack && !isBusy(task) && !isWaiting(task);
  const placed = workspace.putBackAt;
  const can = canPut(task);
  const record = last(task.workDir);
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
  if (where === "removed") return back;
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
      <div className="f oc-copy-foot">
        <span className={time ? "gr" : "k3"}>
          <Icon name={time ? "check" : "fork"} size="s" />
        </span>
        <span className="k2 el" title={visible(task.projectDir)}>
          {time ? w.at(time) : workspace.canUndoPutBack ? changed : w.unchanged}
        </span>
        <span className="sp" />
        {back}
        {put}
      </div>
    );
  if (!time && !undo) return null;
  return (
    <div className="ln oc-copy-result">
      <span className={time ? "gr" : "am"}>
        <Icon name="folder" />
      </span>
      <b className="el" title={visible(task.projectDir)}>
        {time ? w.placed(name) : changed}
      </b>
      {time && (
        <span className="k3 n">
          {time}
          {record && `，${t.filesCount(record.count)}`}
        </span>
      )}
      <span className="sp" />
      {back}
    </div>
  );
}
