import type { CopyInfo, Task } from "@olivercode/contracts";
import { isBusy, isWaiting } from "../../app/status.ts";
import { pathKey } from "./operations.ts";

export function copyList(copies: CopyInfo[], tasks: ReadonlyMap<string, Task>) {
  const active = new Set(
    [...tasks.values()].filter((t) => isBusy(t) || isWaiting(t)).map((t) => pathKey(t.workDir)),
  );
  const counts = new Map<string, number>();
  for (const task of tasks.values()) {
    if (task.sideOf) continue;
    const key = pathKey(task.workDir);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const eligible: CopyInfo[] = [];
  let busy = 0,
    unsaved = 0,
    total = 0,
    unknown = false;
  for (const c of copies) {
    if (c.bytes === undefined) unknown = true;
    else total += c.bytes;
    if (c.unsaved || c.status === "unknown" || c.status === "unsaved" || c.keep === "protected")
      unsaved++;
    else if (c.keep || active.has(pathKey(c.workDir)) || (counts.get(pathKey(c.workDir)) ?? 0) > 1)
      busy++;
    else eligible.push(c);
  }
  return { eligible, busy, unsaved, total, unknown };
}
