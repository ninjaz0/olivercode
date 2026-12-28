import { randomUUID } from "node:crypto";
import type {
  AutomationScope,
  SecretReference,
  SecretRequest,
  SecretsApi,
  Service,
  Task,
} from "@olivercode/contracts";
import { ServiceError } from "@olivercode/contracts";
import { projectIdentity } from "./grants.ts";
import type { Ledger } from "./ledger.ts";
import { SecretFiles } from "./secret-files.ts";
import { active } from "./state.ts";

export type SecretUse = Pick<SecretRequest, "taskId" | "turnId" | "service" | "purpose" | "field"> &
  Pick<Task, "agentId" | "projectDir">;
type Material = { bytes: Uint8Array; invalidated?: AbortSignal };
export type ResolveSecret = (reference: SecretReference, signal: AbortSignal) => Promise<Material>;
export interface SecretAutomation {
  target(
    task: Task,
    commandId: string,
  ): Promise<Pick<AutomationScope, "kind" | "title" | "id" | "version"> | undefined>;
  automatic(scope: AutomationScope, signal: AbortSignal): Promise<Material | undefined>;
  authorize(
    scope: AutomationScope,
    reference: SecretReference,
    valid: () => boolean,
  ): Promise<string>;
  revoke(input: { grantId: string }): Promise<unknown>;
}
type Pending = {
  scope?: AutomationScope;
  request: SecretRequest;
  valid: () => boolean;
  reading?: AbortController;
  complete: (material?: Material) => void;
};
// What the AI gets back: where to read it, never the value.
export type SecretFile = { file: string; read: string; bash?: string; until: string };
type Held = { taskId: string; clear: () => void };
const expired = () => new ServiceError("secret_expired");
export class Secrets implements Service<typeof SecretsApi> {
  private readonly ledger: Ledger;
  private readonly pending = new Map<string, Pending>();
  private readonly held = new Set<Held>();
  private readonly files = new SecretFiles();
  private readonly resolve?: ResolveSecret;
  private readonly automation?: SecretAutomation;
  constructor(ledger: Ledger, resolve?: ResolveSecret, automation?: SecretAutomation) {
    this.automation = automation;
    this.resolve = resolve;
    this.ledger = ledger;
  }
  subscribe() {
    return () => {};
  }
  readonly handlers: Service<typeof SecretsApi>["handlers"] = {
    submit: async (input) => {
      try {
        const entry = this.ticket(input);
        if (entry.reading) throw new ServiceError("secret_busy");
        entry.complete({ bytes: Buffer.from(input.value, "utf8") });
        return { ok: true };
      } finally {
        input.value = "";
      }
    },
    submitReference: async (input) => {
      const entry = this.ticket(input);
      if (!this.resolve) throw new ServiceError("vault_unavailable");
      if (entry.reading) throw new ServiceError("secret_busy");
      const control = new AbortController();
      entry.reading = control;
      let material: Material | undefined;
      let grantId: string | undefined;
      try {
        material = await this.resolve(input.reference, control.signal);
        // Unlock can outlive the card, its request, or even the entire task.
        if (this.ticket(input) !== entry || control.signal.aborted) throw expired();
        if (material.invalidated?.aborted) throw new ServiceError("vault_removed");
        if (!material.bytes.length) throw new ServiceError("vault_unavailable");
        if (input.remember) {
          if (!entry.scope || !this.automation) throw expired();
          grantId = await this.automation.authorize(
            entry.scope,
            input.reference,
            () => this.ticket(input) === entry && !control.signal.aborted,
          );
          if (
            this.ticket(input) !== entry ||
            control.signal.aborted ||
            material.invalidated?.aborted
          )
            throw expired();
        }
        entry.complete(material);
        material = undefined;
        return { ok: true };
      } catch (error) {
        if (grantId) await this.automation?.revoke({ grantId }).catch(() => {});
        if (control.signal.aborted) throw expired();
        if (
          error instanceof ServiceError &&
          [
            "vault_missing",
            "vault_timeout",
            "vault_removed",
            "simulation_only",
            "secret_expired",
          ].includes(error.code)
        )
          throw new ServiceError(error.code);
        throw new ServiceError("vault_unavailable");
      } finally {
        material?.bytes.fill(0);
        entry.reading = undefined;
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
    if (pending.request.expiresAt <= Date.now() || !pending.valid()) {
      pending.complete();
      throw expired();
    }
    return pending;
  }
  private async dispatch(task: Task, scope: SecretUse): Promise<AutomationScope | undefined> {
    const { plan, turn } = this.ledger.turn(scope.taskId, scope.turnId);
    if (turn.outsideRequest || !plan.commandId || !this.automation) return;
    const target = await this.automation.target(task, plan.commandId);
    if (!target) return;
    const { agentId, projectDir, field, service, purpose } = scope;
    return {
      ...target,
      version: JSON.stringify([
        target.version,
        projectIdentity(projectDir),
        task.permission,
        task.modelId,
      ]),
      agentId,
      projectDir,
      field,
      service,
      purpose,
    };
  }
  // `conceal` hears the value once, so later output of the program can be masked.
  request(
    scope: SecretUse,
    signal: AbortSignal,
    valid: () => boolean,
    conceal?: (value: string) => void,
  ) {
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
    return new Promise<SecretFile>((resolve, reject) => {
      let shown = false;
      const cancel = () => complete();
      const timer = setTimeout(cancel, 300000).unref();
      const complete = (source?: Material) => {
        const pending = this.pending.get(taskId);
        if (pending?.request !== request) {
          source?.bytes.fill(0);
          return;
        }
        this.pending.delete(taskId);
        if (!source) pending.reading?.abort();
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        try {
          const current = this.ledger.task(taskId);
          if (
            (shown && current.secret?.requestId !== request.requestId) ||
            current.turnId !== turnId ||
            !active(current.state)
          )
            throw expired();
          if (shown)
            this.ledger.db.transaction(() => {
              current.secret = undefined;
              this.ledger.refreshWaiting(current);
            });
          if (!source) {
            reject(expired());
            return;
          }
          if (
            !valid() ||
            signal.aborted ||
            source.invalidated?.aborted ||
            Date.now() >= request.expiresAt
          )
            throw expired();
          const { bytes, invalidated } = source;
          const text = Buffer.from(bytes).toString("utf8");
          conceal?.(text);
          const { file, remove } = this.files.write(bytes);
          bytes.fill(0);
          const held: Held = {
            taskId,
            clear: () => {
              invalidated?.removeEventListener("abort", held.clear);
              this.held.delete(held);
              remove();
            },
          };
          this.held.add(held);
          invalidated?.addEventListener("abort", held.clear, { once: true });
          const quote = (path: string) => `"$(cat '${path.replaceAll("'", "'\\''")}')"`;
          const windows = process.platform === "win32";
          resolve({
            file,
            read: windows
              ? `(Get-Content -Raw -Encoding UTF8 -LiteralPath '${file.replaceAll("'", "''")}')`
              : quote(file),
            // Some programs run their commands in Git Bash on Windows.
            bash: windows ? quote(file.replaceAll("\\", "/")) : undefined,
            until: "本轮结束就删除。在命令里读取，不要打印或写进回答。",
          });
        } catch {
          reject(expired());
          source?.bytes.fill(0);
          if (source) throw expired();
        }
      };
      const pending: Pending = { request, complete, valid };
      this.pending.set(taskId, pending);
      signal.addEventListener("abort", cancel, { once: true });
      const begin = async () => {
        if (this.automation && (task.scheduleId || task.flowRunId)) {
          const context = await this.dispatch(task, scope).catch(() => undefined);
          if (context && valid() && this.pending.get(taskId) === pending) {
            const control = new AbortController();
            pending.reading = control;
            const result = await this.automation
              .automatic(context, control.signal)
              .catch(() => undefined);
            pending.reading = undefined;
            if (result) {
              const current = await this.dispatch(task, scope).catch(() => undefined);
              if (
                current &&
                current.id === context.id &&
                current.version === context.version &&
                !result.invalidated?.aborted
              )
                return complete(result);
              result.bytes.fill(0);
            }
            pending.scope = context;
            request.automation = context.title;
          }
        }
        if (this.pending.get(taskId) !== pending) return;
        if (!valid() || signal.aborted) return cancel();
        const current = this.ledger.task(taskId);
        this.ledger.db.transaction(() => {
          current.secret = request;
          this.ledger.refreshWaiting(current);
        });
        shown = true;
      };
      void begin().catch(cancel);
    });
  }
  revoke(taskId: string) {
    this.pending.get(taskId)?.complete();
    for (const item of [...this.held]) if (item.taskId === taskId) item.clear();
  }
  async close() {
    for (const entry of this.pending.values()) entry.complete();
    for (const item of [...this.held]) item.clear();
    this.files.close();
  }
}
