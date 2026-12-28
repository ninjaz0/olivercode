import type {
  AppClient,
  Change,
  EnginePort,
  FileDiff,
  GitChanges,
  GitSource,
  Skip,
} from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { visiblePath } from "./display.ts";
import { schedule } from "./jobs.ts";

export function useResource<T>(
  load: ((signal: AbortSignal) => Promise<T>) | null,
  revision?: unknown,
) {
  const [current, set] = useState<{
    load: typeof load;
    data: T | null;
    error?: unknown;
    revision: unknown;
  }>();
  const settled = current && current.load === load && current.revision === revision;
  useEffect(() => {
    if (!load || settled) return;
    const controller = new AbortController();
    const finish = (data: T | null, error?: unknown) => {
      if (!controller.signal.aborted) set({ load, data, error, revision });
    };
    void load(controller.signal).then(finish, (e) => finish(null, e));
    return () => controller.abort();
  }, [load, settled, revision]);
  return {
    error: settled ? current.error : undefined,
    data: settled ? current.data : undefined,
    retry: () => set(undefined),
  };
}
export function queries(
  engine: EnginePort,
  taskId: string,
  turnId: string,
  whole: boolean,
  comparison?: { api: AppClient["git"]; workDir: string; source: GitSource },
) {
  let view: GitChanges | undefined;
  async function list(
    signal?: AbortSignal,
  ): Promise<{ changes: Change[]; skipped: Skip[]; git?: GitChanges }> {
    if (comparison) {
      const { api, workDir, source } = comparison;
      const current = await api.changes({ workDir, source });
      signal?.throwIfAborted();
      view = current;
      return { changes: view.changes, skipped: [], git: view };
    }
    const res = await engine.request(
      whole ? { type: "task_changes", taskId } : { type: "changes", taskId, turnId },
    );
    if (res.type !== "changes" && res.type !== "task_changes") throw new Error("changes");
    return res;
  }
  async function file(path: string): Promise<FileDiff> {
    if (comparison) {
      if (!view) throw new Error("stale_plan");
      return comparison.api.file({ workDir: comparison.workDir, viewId: view.viewId, path });
    }
    const res = await engine.request(
      whole ? { type: "task_diff", taskId, path } : { type: "diff", taskId, turnId, path },
    );
    if (
      (res.type !== "diff" && res.type !== "task_diff") ||
      res.change.path !== path ||
      res.change.binary
    )
      throw new Error("diff");
    return res;
  }
  async function preview() {
    const res = await engine.request({ type: "undo_preview", taskId, turnId });
    if (res.type !== "undo_preview") throw new Error("preview");
    return new Map(res.files.map((f) => [f.path, f]));
  }
  async function find(changes: Change[], search: string, signal: AbortSignal) {
    const result: Change[] = [];
    for (const change of changes) {
      signal.throwIfAborted();
      if (nameMatches(change, search)) {
        result.push(change);
      } else if (!change.binary && change.kind !== "renamed") {
        const { before, after, change: detail } = await file(change.path);
        if (detail.binary) continue;
        signal.throwIfAborted();
        const matched = await new Promise<boolean>((resolve, reject) => {
          const cancel = schedule(
            {
              source: { path: change.path, layout: "unified", before, after, search },
              view: {},
              findOnly: true,
            },
            (page) => {
              signal.removeEventListener("abort", abort);
              if (!page) reject(new Error("search"));
              else resolve(page.matches > 0);
            },
          );
          function abort() {
            cancel();
            reject(signal.reason);
          }
          signal.addEventListener("abort", abort, { once: true });
        });
        if (matched) result.push(change);
      }
    }
    return result;
  }
  return { list, file, preview, find };
}

export function nameMatches(change: Change, search: string) {
  return [change.path, change.oldPath].some(
    (path) => path && visiblePath(path).toLowerCase().includes(search),
  );
}
