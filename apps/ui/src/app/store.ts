// The interface's copy of the engine's state. The engine owns it, this only mirrors events.
import type {
  AgentStatus,
  AppClient,
  Conversation,
  EngineEvent,
  EnginePort,
  Entry,
  Group,
  Project,
  QueuedMessage,
  Quota,
  SnapshotProgress,
  Task,
  Turn,
} from "@olivercode/contracts";
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { rememberAgent } from "./agents.ts";

export interface TaskDetail {
  page?: Conversation["page"];
  turns: Turn[];
  entries: Entry[];
  queue: QueuedMessage[];
  progress?: SnapshotProgress;
}
export interface AppState {
  ready: boolean;
  syncError?: boolean;
  missingLists?: boolean;
  detailErrors?: ReadonlyMap<string, true>;
  tasks: ReadonlyMap<string, Task>;
  // Side questions, by their own task ID. Never part of `tasks`, so no list or count sees them.
  sides: ReadonlyMap<string, Task>;
  // Only tasks some page has asked for with `open`.
  details: ReadonlyMap<string, TaskDetail>;
  projects: ReadonlyMap<string, Project>;
  groups: ReadonlyMap<string, Group>;
  agents: ReadonlyMap<string, { status: AgentStatus; quota: Quota }>;
}
const put = <V>(map: ReadonlyMap<string, V>, key: string, value: V) => new Map(map).set(key, value);
const drop = <V>(map: ReadonlyMap<string, V>, key: string) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};
function upsert<T>(list: readonly T[], value: T, same: (item: T) => boolean) {
  const i = list.findLastIndex(same);
  return i < 0 ? [...list, value] : list.with(i, value);
}
export function reduce(state: AppState, event: EngineEvent): AppState {
  const detail = (taskId: string, change: (old: TaskDetail) => TaskDetail): AppState => {
    const old = state.details.get(taskId);
    return old ? { ...state, details: put(state.details, taskId, change(old)) } : state;
  };
  switch (event.type) {
    case "task": {
      const { task } = event;
      return task.sideOf
        ? { ...state, sides: put(state.sides, task.taskId, task) }
        : { ...state, tasks: put(state.tasks, task.taskId, task) };
    }
    case "task_deleted":
      return {
        ...state,
        tasks: drop(state.tasks, event.taskId),
        sides: drop(state.sides, event.taskId),
        details: drop(state.details, event.taskId),
        detailErrors: state.detailErrors && drop(state.detailErrors, event.taskId),
      };
    case "turn":
      return detail(event.turn.taskId, (d) => ({
        ...d,
        turns: upsert(d.turns, event.turn, (t) => t.turnId === event.turn.turnId),
      }));
    case "entry":
      return detail(event.entry.taskId, (d) => ({
        ...d,
        entries: upsert(d.entries, event.entry, (e) => e.entryId === event.entry.entryId),
      }));
    case "entries_removed": {
      const gone = new Set(event.entryIds);
      return detail(event.taskId, (d) => ({
        ...d,
        entries: d.entries.filter((e) => !gone.has(e.entryId)),
      }));
    }
    case "queue":
      return detail(event.taskId, (d) => ({ ...d, queue: event.messages }));
    case "snapshot_progress":
      return detail(event.taskId, (d) => ({
        ...d,
        progress: event.progress.done ? undefined : event.progress,
      }));
    case "agent_removed":
      return { ...state, agents: drop(state.agents, event.agentId) };
    case "agent":
      return {
        ...state,
        agents: put(state.agents, event.status.agentId, {
          status: event.status,
          quota: event.quota,
        }),
      };
    case "project": {
      const { type: _type, seq: _seq, at: _at, ...project } = event;
      return { ...state, projects: put(state.projects, project.projectDir, project) };
    }
    case "group":
      return { ...state, groups: put(state.groups, event.group.groupId, event.group) };
    case "group_deleted":
      return { ...state, groups: drop(state.groups, event.groupId) };
    case "receipt":
      return state;
  }
}
const empty: AppState = {
  ready: false,
  tasks: new Map(),
  sides: new Map(),
  details: new Map(),
  projects: new Map(),
  groups: new Map(),
  agents: new Map(),
};
function taskOf(event: EngineEvent) {
  if (event.type === "turn") return event.turn.taskId;
  if (event.type === "entry") return event.entry.taskId;
  return "taskId" in event ? event.taskId : undefined;
}
export class AppStore {
  private state = empty;
  private seq = 0;
  private readonly listeners = new Set<() => void>();
  // Events that arrive while a snapshot is being read are replayed on top of it.
  private held: EngineEvent[] = [];
  private syncing?: Promise<void>;
  private frame = 0;
  // Survives a second disconnection between reading the lists and replaying the log.
  private readonly requested = new Set<string>();
  private readonly opening = new Map<string, Promise<void>>();
  // Events for a conversation that is still being read.
  private readonly early = new Map<string, EngineEvent[]>();
  private readonly engine: EnginePort;
  constructor(client: Pick<AppClient, "engine">) {
    this.engine = client.engine;
    this.engine.subscribe((event) => {
      if (this.syncing || !this.state.ready || this.state.syncError || event.seq > this.seq + 1) {
        if (!this.state.syncError) this.held.push(event);
        void this.refresh();
      } else if (event.seq > this.seq) {
        this.apply(event);
      }
    });
    void this.refresh();
  }
  get = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private set(next: AppState) {
    if (next === this.state) return;
    if (next.agents !== this.state.agents)
      for (const { status } of next.agents.values()) rememberAgent(status);
    this.state = next;
    // Streams send many small events. Draw at most once per frame.
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      for (const l of this.listeners) l();
    });
  }
  private apply(event: EngineEvent) {
    this.seq = event.seq;
    const id = taskOf(event);
    if (event.type === "task_deleted") {
      this.requested.delete(event.taskId);
      this.early.delete(event.taskId);
      this.opening.delete(event.taskId);
    } else if (id) this.early.get(id)?.push(event);
    this.set(reduce(this.state, event));
  }
  // Focus, a gap in the stream and manual retry all join the same replay.
  refresh(): Promise<void> {
    this.syncing ??= Promise.resolve().then(() => this.sync());
    return this.syncing;
  }
  private async sync() {
    let lastReset: number | undefined;
    try {
      let lastGap: number | undefined;
      let snapshot = !this.state.ready || !!this.state.syncError;
      for (;;) {
        const page = await this.engine.request({
          type: "events",
          after: snapshot ? 0 : this.seq,
          limit: snapshot ? 1 : 500,
        });
        if (page.type !== "events") throw new Error("invalid_events");
        if (snapshot || page.resetRequired || page.latestSeq < this.seq) {
          if (page.latestSeq < this.seq) this.held = [];
          if (lastReset === page.latestSeq) throw new Error("repeated_reset");
          lastReset = page.latestSeq;
          await this.load(page.latestSeq);
          snapshot = false;
          // Check the log again even if there is no push after a missed event.
          continue;
        }
        const before = this.seq;
        for (const event of page.events) {
          if (event.seq <= this.seq) continue;
          if (event.seq !== this.seq + 1) throw new Error("invalid_sequence");
          this.apply(event);
        }
        if (this.seq < page.latestSeq) {
          if (this.seq === before) throw new Error("incomplete_events");
          continue;
        }
        this.held.sort((a, b) => a.seq - b.seq);
        let gap = false;
        for (const event of this.held) {
          if (event.seq <= this.seq) continue;
          if (event.seq !== this.seq + 1) {
            if (event.seq <= page.latestSeq) throw new Error("invalid_sequence");
            gap = true;
            break;
          }
          this.apply(event);
        }
        if (!gap) break;
        if (this.seq === before && this.held.at(-1)?.seq === lastGap) {
          throw new Error("incomplete_events");
        }
        lastGap = this.held.at(-1)?.seq;
      }
    } catch {
      this.set({ ...this.state, syncError: true });
      return;
    } finally {
      this.held = [];
      this.syncing = undefined;
    }
    // A task may have been created or removed after the tasks query.
    if (lastReset !== undefined) {
      for (const id of this.requested) {
        if (this.state.tasks.has(id) || this.state.sides.has(id)) void this.open(id);
        else this.requested.delete(id);
      }
    }
  }
  private async load(at: number) {
    const optional = async (type: "projects" | "groups") => {
      try {
        const r = await this.engine.request({ type });
        if (r.type === type) return r;
        if (r.type !== "receipt" || r.error !== "not_implemented") throw new Error("invalid_list");
      } catch (e) {
        if (!(e instanceof Error && e.message === "not_implemented")) throw e;
      }
    };
    const [tasks, projects, groups, agents] = await Promise.all([
      this.engine.request({ type: "tasks" }),
      optional("projects"),
      optional("groups"),
      this.engine.request({ type: "agents" }),
    ]);
    if (tasks.type !== "tasks" || agents.type !== "agents") throw new Error("invalid_snapshot");
    const byId = <T>(list: T[], key: (item: T) => string) => new Map(list.map((x) => [key(x), x]));
    // Invalidate replies from older reads before replacing the snapshot.
    this.opening.clear();
    this.early.clear();
    this.seq = at;
    this.set({
      ready: true,
      missingLists: !projects || !groups,
      details: new Map(),
      tasks: byId(
        tasks.tasks.filter((t) => !t.sideOf),
        (t) => t.taskId,
      ),
      sides: byId(
        tasks.tasks.filter((t) => t.sideOf),
        (t) => t.taskId,
      ),
      projects: byId(projects?.type === "projects" ? projects.projects : [], (p) => p.projectDir),
      groups: byId(groups?.type === "groups" ? groups.groups : [], (g) => g.groupId),
      agents: byId(agents.agents, (a) => a.status.agentId),
    });
  }
  // Loads a task's conversation once, then events keep it current.
  open(taskId: string): Promise<void> {
    this.requested.add(taskId);
    if (this.state.details.has(taskId)) return Promise.resolve();
    const pending = this.opening.get(taskId);
    if (pending) return pending;
    if (this.state.detailErrors?.has(taskId))
      this.set({ ...this.state, detailErrors: drop(this.state.detailErrors, taskId) });
    const early: EngineEvent[] = [];
    this.early.set(taskId, early);
    const run = this.engine
      .request({
        type: "conversation",
        taskId,
        page: this.state.sides.has(taskId) ? undefined : { limit: 60 },
      })
      .then((r) => {
        if (this.early.get(taskId) !== early) return this.opening.get(taskId);
        if (r.type !== "conversation" || r.task.taskId !== taskId)
          throw new Error("invalid_conversation");
        const { turns, queue, page } = r;
        const entries = page?.pinned?.length ? [...page.pinned, ...r.entries] : r.entries;
        const details = put(this.state.details, taskId, { turns, entries, queue, page });
        this.set(early.reduce(reduce, { ...this.state, details }));
      });
    this.opening.set(taskId, run);
    const finish = (failed: boolean) => {
      if (this.early.get(taskId) !== early) return;
      this.early.delete(taskId);
      this.opening.delete(taskId);
      if (failed)
        this.set({
          ...this.state,
          detailErrors: put(this.state.detailErrors ?? new Map(), taskId, true),
        });
    };
    void run.then(
      () => finish(false),
      () => finish(true),
    );
    return run;
  }
}
export const StoreContext = createContext<AppStore | null>(null);
export function useStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error("no_store");
  return store;
}
// `pick` must return something stable for equal state: a stored value, not a new array.
export function useApp<T>(pick: (state: AppState) => T): T {
  const store = useStore();
  const last = useRef<{ state: AppState; value: T; pick: (state: AppState) => T }>(undefined);
  return useSyncExternalStore(store.subscribe, () => {
    const state = store.get();
    if (last.current?.state !== state || last.current.pick !== pick)
      last.current = { state, value: pick(state), pick };
    return last.current.value;
  });
}
export function useTaskDetail(taskId: string) {
  const store = useStore();
  const ready = useApp((s) => s.ready);
  useEffect(() => {
    if (ready) void store.open(taskId);
  }, [store, ready, taskId]);
  return useApp((s) => s.details.get(taskId));
}
