import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import type { DelegatesApi, Service, Task, ToolGrant, ToolScope } from "@olivercode/contracts";
import { Approval, ServiceError } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./paths.ts";
import { active } from "./state.ts";

export interface SavedGrant {
  grant: ToolGrant;
  identity: string;
}
type Listener = (event: { type: "changed" }) => void;
export function projectIdentity(dir: string) {
  const stat = statSync(dir, { bigint: true });
  return [stat.dev, stat.ino, stat.birthtimeNs].join("/");
}
export class Grants implements Service<typeof DelegatesApi> {
  private readonly ledger: Ledger;
  private readonly listeners = new Set<Listener>();
  private readonly awaiting = new Map<string, (option?: string) => void>();
  private readonly version: (agentId: string) => string | undefined;
  constructor(ledger: Ledger, version: (agentId: string) => string | undefined) {
    this.ledger = ledger;
    this.version = version;
  }
  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private notify() {
    for (const listener of this.listeners) listener({ type: "changed" });
  }
  readonly handlers: Service<typeof DelegatesApi>["handlers"] = {
    grants: async () => this.ledger.db.helpers.grants().map((row) => row.grant),
    revoke: async ({ grantId }) => {
      this.remove((g) => g.grantId === grantId);
      return { ok: true };
    },
  };
  remove(match: (grant: ToolGrant) => boolean) {
    const { db } = this.ledger;
    const remove = db.helpers.grants().filter((row) => match(row.grant));
    if (!remove.length) return;
    db.transaction(() => {
      for (const { grant } of remove) db.helpers.removeGrant(grant.grantId);
    });
    this.notify();
  }
  // A login change may have reached setup storage just before a crash. Recheck
  // when the desktop installs its factories, even if no live factory was replaced.
  clearStale() {
    const obsolete = new Set<string>();
    for (const { grant, identity } of this.ledger.db.helpers.grants()) {
      const source = this.version(grant.agentId);
      const target = this.version(grant.targetAgentId);
      if (!source && !target) continue;
      // No synchronous access to possibly offline projects at startup. find()
      // separately checks the folder identity at the point of use.
      try {
        const saved: unknown = JSON.parse(identity);
        if (
          !Array.isArray(saved) ||
          (source && source !== saved[1]) ||
          (target && target !== saved[2])
        )
          obsolete.add(grant.grantId);
      } catch {
        obsolete.add(grant.grantId);
      }
    }
    if (obsolete.size) this.remove((grant) => obsolete.has(grant.grantId));
  }
  private identity(s: ToolScope) {
    const source = this.version(s.agentId);
    const target = this.version(s.targetAgentId);
    if (!source || !target) return;
    return JSON.stringify([projectIdentity(s.projectDir), source, target]);
  }
  find(s: ToolScope) {
    const identity = this.identity(s);
    if (!identity) return;
    return this.ledger.db.helpers
      .grants()
      .find(
        ({ grant: g, identity: id }) =>
          pathKey(g.projectDir) === pathKey(s.projectDir) &&
          g.agentId === s.agentId &&
          g.tool === s.tool &&
          g.targetAgentId === s.targetAgentId &&
          g.modelId === s.modelId &&
          g.copy === s.copy &&
          identity === id,
      );
  }
  remember(scope: ToolScope) {
    if (this.find(scope)) return;
    const identity = this.identity(scope);
    if (!identity) throw new ServiceError("unsupported");
    const grant: ToolGrant = { ...scope, grantId: randomUUID(), createdAt: Date.now() };
    this.ledger.db.transaction(() =>
      this.ledger.db.helpers.saveGrant({
        grant,
        identity,
      }),
    );
    this.notify();
  }
  approve(requestId: string, option: string) {
    const respond = this.awaiting.get(requestId);
    if (!respond) throw new ServiceError("stale_request");
    respond(option);
  }
  ask(task: Task, scope: ToolScope, text: string, signal: AbortSignal) {
    const requestId = randomUUID();
    signal.throwIfAborted();
    const approval = Approval.parse({
      requestId,
      status: "pending",
      scope,
      title: "叫帮手，会使用你的额度",
      rawInput: text,
      detailsMissing: false,
      options: [
        { optionId: "once", name: "这次允许", kind: "allow_once" },
        ...(this.identity(scope)
          ? [{ optionId: "always", name: "这个项目一直允许", kind: "allow_always" }]
          : []),
        { optionId: "deny", name: "不允许", kind: "reject_once" },
      ],
    });
    return new Promise<string>((resolve, reject) => {
      const cancel = () => finish();
      const finish = (option?: string) => {
        if (!this.awaiting.delete(requestId)) return;
        signal.removeEventListener("abort", cancel);
        if (!option && active(this.ledger.task(task.taskId).state))
          this.ledger.agentEvent(task.taskId, task.turnId, { type: "cancel_request", requestId });
        if (option === "once" || option === "always") resolve(option);
        else reject(new ServiceError("denied"));
      };
      this.awaiting.set(requestId, finish);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        this.ledger.agentEvent(task.taskId, task.turnId, { type: "approval", approval });
      } catch {
        this.awaiting.delete(requestId);
        signal.removeEventListener("abort", cancel);
        reject(new ServiceError("operation_failed"));
      }
    });
  }
  async close() {
    for (const finish of this.awaiting.values()) finish();
    this.listeners.clear();
  }
}
