import type { Command, Entry, Task } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";

export function branchSource(
  ledger: Ledger,
  source: Task,
  all: Entry[],
  cmd: Extract<Command, { type: "branch" }>,
) {
  const destination = cmd.sideProject;
  if (!!destination !== !!source.sideOf) throw new Error("unsupported");
  if (destination) {
    if (source.state !== "completed" || source.box === "archived" || !cmd.entryId || cmd.copy)
      throw new Error("unsupported");
    const target = ledger.project(destination);
    if (
      !target.trusted ||
      target.projectDir !== destination ||
      target.missing ||
      target.recoveryPending
    )
      throw new Error("untrusted_project");
  }
  const eligible = (e: Entry) => {
    if (e.kind !== "message" || e.role !== "assistant" || !e.text.trim() || e.background)
      return false;
    const { turn } = ledger.turn(source.taskId, e.turnId);
    return turn.state === "completed" && !turn.undone && !turn.undonePaths.length;
  };
  const end = cmd.entryId
    ? all.findIndex((e) => e.entryId === cmd.entryId)
    : cmd.completedOnly
      ? all.findLastIndex(eligible)
      : all.length - 1;
  const last = all[end];
  if ((cmd.entryId || cmd.completedOnly) && !last) throw new Error("unknown_message");
  if ((destination || cmd.completedOnly) && (!last || !eligible(last)))
    throw new Error("unknown_message");
  return end;
}
