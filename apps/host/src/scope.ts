import {
  type EngineRequest,
  limitPermission,
  type PermissionMode,
  ScheduleDraft,
  ServiceError,
} from "@olivercode/contracts";
import type { Grants } from "../../desktop/src/transport.ts";
import type { Call } from "../../desktop/src/wire.ts";

// The command line cannot mint picker grants, answer permission cards or change
// credentials. A new task may use what the user chose for that project on the
// desktop, which no command can change, and nothing wider.
export async function authorizeCli(
  { service, method, input }: Call,
  grants: Grants,
  chosen: (projectDir: string) => Promise<PermissionMode>,
) {
  const within = async (projectDir: string, permission: PermissionMode) =>
    permission === "ask" || limitPermission(permission, await chosen(projectDir)) === permission;
  if (Object.keys(grants).length) throw new ServiceError("consent_required");
  if (service === "engine") {
    const req = input as EngineRequest;
    switch (req.type) {
      case "create":
        if (
          !req.attachments &&
          !req.seedId &&
          !req.settings &&
          !req.scheduleId &&
          !req.copy?.setupPlanId &&
          req.permission &&
          (await within(req.projectDir, req.permission))
        )
          return;
        break;
      case "send":
        if (!req.attachments && !req.scheduled && !req.settings) return;
        break;
      case "answer":
        if (!req.attachments) return;
        break;
      case "set_permission":
        if (req.permission === "ask") return;
        break;
      case "set_box":
        if (req.box === "settled" || req.box === "active") return;
        break;
      case "save_project":
        if (!req.actions) return;
        break;
      case "tasks":
      case "projects":
      case "project":
      case "usage":
      case "storage":
      case "agents":
      case "conversation":
      case "reply":
      case "stop":
      case "untrust":
      case "refresh_quota":
      case "task_changes":
        return;
    }
  } else if (
    service === "settings" &&
    method === "set" &&
    input &&
    typeof input === "object" &&
    Object.keys(input).join() === "theme"
  )
    return;
  else if (
    service === "schedules" &&
    method === "save" &&
    input &&
    typeof input === "object" &&
    "schedule" in input
  ) {
    const schedule = ScheduleDraft.safeParse(input.schedule).data;
    if (
      schedule &&
      !schedule.condition &&
      (!schedule.permission || (await within(schedule.projectDir, schedule.permission)))
    )
      return;
  } else {
    const safe: Record<string, string[]> = {
      outside: ["access", "perform"],
      settings: ["get"],
      health: ["status", "tasks", "backups", "preview", "check"],
      local: ["policy", "diagnostics", "backup"],
      flows: ["list", "history", "read", "pending", "start", "stop"],
      remote: ["status", "check", "invite", "revoke"],
      schedules: ["list", "runs", "runNow", "setEnabled", "remove", "restore", "preview"],
    };
    if (Object.hasOwn(safe, service) && safe[service]?.includes(method)) return;
  }
  throw new ServiceError("consent_required");
}
