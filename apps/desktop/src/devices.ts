import type { BrowserReply, DeviceRequest, Task } from "@olivercode/contracts";
import { createDevices, type DeviceOptions } from "@olivercode/devices";
import { nativeImage } from "electron";
import { thumbnail } from "./browser/control.ts";

export function desktopDevices(options: DeviceOptions) {
  const hub = createDevices({
    ...options,
    thumbnail: (png) => thumbnail(nativeImage.createFromBuffer(png)).jpeg,
  });
  const tasks = new Map<
    string,
    Pick<Task, "agentId" | "projectDir" | "turnId" | "state" | "permission">
  >();
  const active = (t: Task["state"]) =>
    ["running", "awaiting_approval", "awaiting_answer"].includes(t);
  function task(next: Task) {
    const { taskId, turnId, projectDir, agentId, permission, state } = next;
    const old = tasks.get(taskId);
    if (old) {
      if (
        old.projectDir !== projectDir ||
        old.agentId !== agentId ||
        old.permission !== permission ||
        next.box === "archived"
      )
        hub.revoke(taskId);
      else if (old.turnId !== turnId || !active(state)) hub.revoke(taskId, old.turnId);
    }
    tasks.set(taskId, { turnId, projectDir, agentId, permission, state });
  }
  return {
    ...hub,
    task,
    ready(initial: Task[]) {
      hub.reset();
      tasks.clear();
      for (const t of initial) task(t);
    },
    deleted(taskId: string) {
      tasks.delete(taskId);
      hub.reset(taskId);
    },
    async call(request: DeviceRequest, signal: AbortSignal): Promise<BrowserReply> {
      const current = tasks.get(request.taskId);
      if (!current || current.turnId !== request.turnId || !active(current.state))
        return { error: "denied", untrusted: "" };
      return hub.call(request, signal);
    },
  };
}
