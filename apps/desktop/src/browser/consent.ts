import { randomUUID } from "node:crypto";
import { type BrowserAccess, BrowserPrompt, ServiceError } from "@olivercode/contracts";
import { loopback } from "./history.ts";

type Scope = Pick<BrowserPrompt, "taskId" | "turnId">;
type Decision = "once" | "task" | "deny";
type Pending = { prompt: BrowserPrompt; finish: (decision: Decision | "timeout") => void };
export function consent(notify: (taskId: string) => void) {
  const sites = new Map<string, Set<string>>();
  const waiting = new Map<string, Pending>();
  function request(data: Omit<BrowserPrompt, "id">) {
    const prompt = BrowserPrompt.parse({ ...data, id: randomUUID() });
    if (waiting.has(data.taskId)) throw new ServiceError("busy");
    return new Promise<void>((resolve, reject) => {
      // People walk away while a task runs. Ending the turn withdraws the question anyway.
      const timer = setTimeout(() => finish("timeout"), 600_000).unref();
      function finish(decision: Decision | "timeout") {
        clearTimeout(timer);
        waiting.delete(prompt.taskId);
        if (decision === "task" && prompt.kind === "site") {
          const allowed = sites.get(prompt.taskId) ?? new Set();
          allowed.add(prompt.origin);
          sites.set(prompt.taskId, allowed);
        }
        notify(prompt.taskId);
        if (decision === "deny" || decision === "timeout")
          reject(new ServiceError(decision === "deny" ? "access_denied" : "preview_timeout"));
        else resolve();
      }
      waiting.set(data.taskId, { prompt, finish });
      notify(data.taskId);
    });
  }
  function cancel(scope: Scope) {
    const pending = waiting.get(scope.taskId);
    if (pending?.prompt.turnId === scope.turnId) pending.finish("deny");
  }
  return {
    pending: (id: string) => waiting.get(id)?.prompt,
    async site(access: BrowserAccess, scope: Scope, origin: string) {
      if (access === "off") throw new ServiceError("access_denied");
      if ((access === "local" && loopback(origin)) || sites.get(scope.taskId)?.has(origin)) return;
      return request({
        taskId: scope.taskId,
        turnId: scope.turnId,
        origin,
        kind: "site",
        purpose:
          "在任务临时标签里打开网页，查看内容、截图、检查报错，点击并测试表单。对外发送等操作会单独询问。",
        fields: [],
      });
    },
    record: (scope: Scope, origin: string, keys: boolean) =>
      request({
        taskId: scope.taskId,
        turnId: scope.turnId,
        origin,
        kind: "record",
        purpose: `打开这个任务的临时网页并录屏，最长 1 分钟。${keys ? "会叠加按键提示，略过密码框里的按键。" : ""}录完由你回看，不会自动发出。`,
        fields: [],
      }),
    effect: (scope: Scope, origin: string, purpose: string, fields: string[]) =>
      request({
        taskId: scope.taskId,
        turnId: scope.turnId,
        origin,
        kind: "effect",
        purpose,
        fields,
      }),
    answer(input: Scope & { id: string; decision: Decision }) {
      const p = waiting.get(input.taskId);
      if (
        !p ||
        p.prompt.id !== input.id ||
        p.prompt.turnId !== input.turnId ||
        (input.decision === "task" && p.prompt.kind !== "site")
      )
        throw new ServiceError("preview_expired");
      p.finish(input.decision);
    },
    cancel,
    clear(id?: string) {
      if (id) {
        waiting.get(id)?.finish("deny");
        sites.delete(id);
      } else {
        for (const p of waiting.values()) p.finish("deny");
        sites.clear();
      }
    },
  };
}
