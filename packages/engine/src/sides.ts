import type { Task } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import type { Scheduler } from "./scheduler.ts";
import { active } from "./state.ts";

export function archiveSides(ledger: Ledger, task: Task) {
  const { db } = ledger;
  if (task.sideOf) {
    db.remove("sideArchives", task.taskId);
    return;
  }
  for (const side of db.all("tasks")) {
    if (side.sideOf !== task.taskId) continue;
    if (task.box === "archived") {
      if (side.box === "archived") continue;
      if (side.state === "queued") ledger.finish(side, "stopped", "stopped");
      db.put("sideArchives", side.taskId, true, side.taskId);
      ledger.saveTask({ ...side, box: "archived" });
    } else if (db.get("sideArchives", side.taskId)) {
      db.remove("sideArchives", side.taskId);
      ledger.saveTask({ ...side, box: "active" });
    }
  }
}

export async function stopSides(ledger: Ledger, scheduler: Scheduler, sides: Task[]) {
  // Cancel the waiting ones before freeing either read slot.
  ledger.db.transaction(() => {
    for (const side of sides)
      if (side.state === "queued") ledger.finish(side, "stopped", "stopped");
  });
  await Promise.all(
    sides.filter((s) => active(s.state)).map((s) => scheduler.stop(s.taskId, "stopped")),
  );
}
