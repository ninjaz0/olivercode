import type {
  Change,
  Command,
  EnginePort,
  Receipt,
  Response,
  Skip,
  UndoCandidate,
} from "@olivercode/contracts";

export type Restore = Extract<Command, { type: "undo" | "redo" | "recover" }>;
type Undo = Extract<Restore, { type: "undo" }>;
export interface Preview {
  files: UndoCandidate[];
  changes: Map<string, Change>;
  skipped: Skip[];
  mixed: boolean;
}
export const canSelect = (file: UndoCandidate) => file.canUndo && !file.undone && !file.reason;
export function defaults(files: UndoCandidate[]) {
  return new Set(files.filter((f) => canSelect(f) && !f.modified).map((f) => f.path));
}
export function skips(...lists: Skip[][]) {
  return [...new Map(lists.flat().map((s) => [JSON.stringify([s.path, s.reason]), s])).values()];
}

export async function readPreview(
  engine: EnginePort,
  taskId: string,
  turnId: string,
  path?: string,
): Promise<Preview> {
  const result = await engine.request({ type: "undo_preview", taskId, turnId });
  if (result.type !== "undo_preview") throw new Error("preview");
  const details = await engine.request({ type: "changes", taskId, turnId });
  if (details.type !== "changes") throw new Error("changes");
  const changes = new Map(details.changes.map((c) => [c.path, c]));
  const byPath = new Map(result.files.map((f) => [f.path, f]));
  const files: UndoCandidate[] = [];
  for (const change of details.changes) {
    if (path !== undefined && path !== change.path) continue;
    const candidate = byPath.get(change.path);
    if (candidate && candidate.oldPath !== change.oldPath) throw new Error("inconsistent_preview");
    files.push(
      candidate ?? {
        path: change.path,
        oldPath: change.oldPath,
        canUndo: false,
        modified: false,
        undone: false,
        reason: "unavailable",
      },
    );
  }
  for (const f of result.files) {
    if (changes.has(f.path) || (path !== undefined && path !== f.path)) continue;
    if (canSelect(f)) throw new Error("inconsistent_preview");
    files.push(f);
  }
  return { files, changes, skipped: details.skipped, mixed: result.requiresConfirmation };
}

export function undoSelection(
  taskId: string,
  turnId: string,
  preview: Preview,
  selected: ReadonlySet<string>,
  confirmed: boolean,
): Undo | undefined {
  if (preview.mixed && !confirmed) return;
  const paths = preview.files
    .filter((f) => canSelect(f) && selected.has(f.path))
    .map((f) => f.path);
  if (!paths.length || paths.length !== selected.size) return;
  // Never blanket-authorize overwrites based on a scan. The engine checks both
  // ends of a rename again at execution time and returns the actual conflicts.
  return {
    type: "undo",
    taskId,
    turnId,
    commandId: crypto.randomUUID(),
    paths,
    ...(preview.mixed && { confirmMixedChanges: true }),
  };
}

export function conflicts(command: Restore, receipt: Receipt, preview?: Preview) {
  if (
    command.type === "recover" ||
    receipt.status !== "conflict" ||
    command.commandId !== receipt.commandId ||
    !receipt.conflicts?.length
  )
    return;
  const paths = [...new Set([...(command.overwrite ?? []), ...receipt.conflicts])];
  if (command.type === "undo") {
    const allowed = new Set(command.paths);
    for (const f of preview?.files ?? [])
      if (allowed.has(f.path) && f.oldPath) allowed.add(f.oldPath);
    if (paths.some((p) => !allowed.has(p))) return;
  }
  // A previously confirmed path still in conflict could not be backed up safely.
  if (receipt.conflicts.some((p) => command.overwrite?.includes(p))) return;
  return paths;
}
export function confirmConflict(
  command: Restore,
  receipt: Receipt,
  preview?: Preview,
): Restore | undefined {
  const overwrite = conflicts(command, receipt, preview);
  if (command.type === "recover" || !overwrite) return;
  return { ...command, commandId: crypto.randomUUID(), overwrite };
}

interface Attempt {
  command: Restore;
  status: "waiting" | "unknown" | "finished";
  receipt?: Receipt;
}

// One in-flight operation per project, shared by the conversation, board and panel.
// The command survives a view closing. A transport retry resends the exact same request.
export function createSession(engine: EnginePort) {
  const listeners = new Set<() => void>();
  let state: Attempt | undefined;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function update(next: Attempt) {
    state = next;
    for (const listener of listeners) listener();
  }
  function receive(command: Restore, result: Response) {
    if (
      state?.command !== command ||
      state.status === "finished" ||
      result.type !== "receipt" ||
      result.commandId !== command.commandId ||
      result.status === "accepted"
    )
      return;
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
    update({ command, status: "finished", receipt: result });
  }
  function send(command: Restore) {
    if (
      state &&
      state.status !== "finished" &&
      !(state.status === "unknown" && state.command === command)
    )
      return false;
    const attempt: Attempt = { command, status: "waiting" };
    update(attempt);
    function unknown() {
      if (state === attempt) update({ command, status: "unknown" });
    }
    clearTimeout(timer);
    timer = setTimeout(unknown, 10_000);
    try {
      unsubscribe ??= engine.subscribe((event) => {
        if (event.type === "receipt") receive(command, event.receipt);
      });
      void engine.request(command).then((r) => {
        receive(command, r);
        if (r.type !== "receipt" || r.commandId !== command.commandId) unknown();
      }, unknown);
    } catch {
      unknown();
    }
    return true;
  }
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send,
  };
}
type Session = ReturnType<typeof createSession>;
const projects = new WeakMap<EnginePort, Map<string, Session>>();
export function sessionFor(engine: EnginePort, projectDir: string) {
  const map = projects.get(engine) ?? new Map<string, Session>();
  projects.set(engine, map);
  const session = map.get(projectDir) ?? createSession(engine);
  map.set(projectDir, session);
  return session;
}
