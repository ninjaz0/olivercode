import type { CopyInfo, Task } from "@olivercode/contracts";
import { isBusy, isWaiting } from "../../app/status.ts";
import { pathKey } from "./operations.ts";

export function copyList(copies: CopyInfo[], tasks: ReadonlyMap<string, Task>) {
  const active = new Set(
    [...tasks.values()].filter((t) => isBusy(t) || isWaiting(t)).map((t) => pathKey(t.workDir)),
  );
  const eligible: CopyInfo[] = [];
  let busy = 0,
    unsaved = 0,
    total = 0,
    unknown = false;
  for (const c of copies) {
    if (c.bytes === undefined) unknown = true;
    else total += c.bytes;
    if (c.unsaved) unsaved++;
    else if (active.has(pathKey(c.workDir))) busy++;
    else eligible.push(c);
  }
  return { eligible, busy, unsaved, total, unknown };
}
