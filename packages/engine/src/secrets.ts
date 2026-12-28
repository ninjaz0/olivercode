import { randomUUID } from "node:crypto";
import type { SecretRequest, SecretsApi, Service, Task } from "@olivercode/contracts";
import { ServiceError } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { active } from "./state.ts";

export type SecretUse = Pick<SecretRequest, "taskId" | "turnId" | "service" | "purpose" | "field"> &
  Pick<Task, "agentId" | "projectDir">;
// A future system vault can supply mutable bytes in place of the card.
export interface SecretSource {
  take(): Uint8Array;
}
type Pending = { request: SecretRequest; complete: (source?: SecretSource) => void };
type Held = {
  used: boolean;
  valid: () => boolean;
  scope: SecretUse;
  bytes: Uint8Array;
  expiresAt: number;
  clear: () => void;
};
const expired = () => new ServiceError("secret_expired");
export class Secrets implements Service<typeof SecretsApi> {
  private readonly ledger: Ledger;
  private readonly pending = new Map<string, Pending>();
  private readonly held = new Map<string, Held>();
  constructor(ledger: Ledger) {
    this.ledger = ledger;
  }
  subscribe() {
    return () => {};
  }
  readonly handlers: Service<typeof SecretsApi>["handlers"] = {
    submit: async (input) => {
      try {
        const entry = this.ticket(input);
        entry.complete({ take: () => Buffer.from(input.value, "utf8") });
        return { ok: true };
      } finally {
        input.value = "";
      }
    },
    decline: async (input) => {
      this.ticket(input).complete();
      return { ok: true };
    },
  };
  private ticket({
    taskId,
    turnId,
    requestId,
  }: Pick<SecretRequest, "taskId" | "turnId" | "requestId">) {
    const pending = this.pending.get(taskId);
    if (!pending || pending.request.turnId !== turnId || pending.request.requestId !== requestId)
      throw expired();
    if (pending.request.expiresAt <= Date.now()) {
      pending.complete();
      throw expired();
    }
    return pending;
  }
  request(scope: SecretUse, signal: AbortSignal, valid: () => boolean) {
    const { taskId, turnId, service, purpose, field } = scope;
    if (signal.aborted || this.pending.has(taskId) || !valid()) throw expired();
    const task = this.ledger.task(taskId);
    const request: SecretRequest = {
      taskId,
      turnId,
      service,
      purpose,
      field,
      requestId: randomUUID(),
      expiresAt: Date.now() + 300000,
    };
    return new Promise<{ ref: string }>((resolve, reject) => {
      const cancel = () => complete();
      const timer = setTimeout(cancel, 300000).unref();
      const complete = (source?: SecretSource) => {
        if (!this.pending.delete(taskId)) return;
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        try {
          const current = this.ledger.task(taskId);
          if (current.secret?.requestId !== request.requestId || !active(current.state))
            throw expired();
          this.ledger.db.transaction(() => {
            current.secret = undefined;
            this.ledger.refreshWaiting(current);
          });
          if (!source) {
            reject(expired());
            return;
          }
          if (!valid() || signal.aborted || Date.now() >= request.expiresAt) throw expired();
          const ref = randomUUID();
          const bytes = source.take();
          const clear = () => {
            this.held.delete(ref);
            clearTimeout(expire);
            bytes.fill(0);
          };
          const expire = setTimeout(clear, 60000).unref();
          this.held.set(ref, {
            used: false,
            valid,
            scope: { ...scope },
            bytes,
            expiresAt: Date.now() + 60000,
            clear,
          });
          resolve({ ref });
        } catch {
          reject(expired());
          if (source) throw expired();
        }
      };
      this.pending.set(taskId, { request, complete });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        this.ledger.db.transaction(() => {
          task.secret = request;
          this.ledger.refreshWaiting(task);
        });
      } catch {
        cancel();
      }
    });
  }
  // Engine-side operations only. No IPC/MCP endpoint can redeem a reference.
  async consume(scope: SecretUse, ref: string, use: (bytes: Uint8Array) => Promise<void>) {
    const item = this.held.get(ref);
    if (
      !item ||
      item.used ||
      (Object.keys(item.scope) as (keyof SecretUse)[]).some((k) => scope[k] !== item.scope[k])
    )
      throw expired();
    try {
      if (item.expiresAt <= Date.now() || !item.valid()) throw expired();
    } catch {
      item.clear();
      throw expired();
    }
    const task = this.ledger.db.get("tasks", scope.taskId);
    if (
      !task ||
      !active(task.state) ||
      task.turnId !== scope.turnId ||
      task.agentId !== scope.agentId ||
      task.projectDir !== scope.projectDir ||
      !this.ledger.project(task.projectDir).trusted
    )
      throw expired();
    item.used = true;
    try {
      await use(item.bytes);
    } catch {
      throw new ServiceError("secret_failed");
    } finally {
      item.clear();
    }
  }
  revoke(taskId: string) {
    this.pending.get(taskId)?.complete();
    for (const item of this.held.values()) if (item.scope.taskId === taskId) item.clear();
  }
  async close() {
    for (const entry of this.pending.values()) entry.complete();
    for (const item of this.held.values()) item.clear();
  }
}
