import { randomUUID } from "node:crypto";
import type {
  SecretReference,
  SecretRequest,
  SecretsApi,
  Service,
  Task,
} from "@olivercode/contracts";
import { ServiceError } from "@olivercode/contracts";
import type { Ledger } from "./ledger.ts";
import { SecretFiles } from "./secret-files.ts";
import { active } from "./state.ts";

export type SecretUse = Pick<SecretRequest, "taskId" | "turnId" | "service" | "purpose" | "field"> &
  Pick<Task, "agentId" | "projectDir">;
type Material = { bytes: Uint8Array; invalidated?: AbortSignal };
export type ResolveSecret = (reference: SecretReference, signal: AbortSignal) => Promise<Material>;
type Pending = {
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
  constructor(ledger: Ledger, resolve?: ResolveSecret) {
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
      try {
        material = await this.resolve(input.reference, control.signal);
        // Unlock can outlive the card, its request, or even the entire task.
        if (this.ticket(input) !== entry || control.signal.aborted) throw expired();
        if (material.invalidated?.aborted) throw new ServiceError("vault_removed");
        if (!material.bytes.length) throw new ServiceError("vault_unavailable");
        entry.complete(material);
        material = undefined;
        return { ok: true };
      } catch (error) {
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
      this.pending.set(taskId, { request, complete, valid });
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
