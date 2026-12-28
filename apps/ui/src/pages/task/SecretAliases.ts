import type { Task } from "@olivercode/contracts";
import type { SensitiveSpan } from "./SecretPaste.ts";

export type Alias = { code: string; name: string; line: number; owner: object | string };
type RecordValue = { expires: number; bytes: Uint8Array; timer: ReturnType<typeof setTimeout> };
const ttl = 300000;
export function taskOwner(task: Pick<Task, "taskId" | "projectDir" | "agentId">) {
  return JSON.stringify([task.taskId, task.projectDir, task.agentId]);
}
// Values are deliberately separate from the draft, component state, and the
// metadata snapshot used by React. Nothing can redeem a code from a message.
export class Aliases {
  private readonly values = new Map<string, RecordValue>();
  private items: Alias[] = [];
  private listeners = new Set<() => void>();
  get = () => this.items;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private update(items: Alias[]) {
    this.items = items;
    for (const listener of this.listeners) listener();
  }
  private remove(code: string) {
    const row = this.values.get(code);
    if (!row) return;
    clearTimeout(row.timer);
    row.bytes.fill(0);
    this.values.delete(code);
    this.update(this.items.filter((x) => x.code !== code));
  }
  replace(text: string, spans: SensitiveSpan[], owner?: object | string) {
    const added: Alias[] = [];
    let copy = "",
      offset = 0,
      line = 1;
    for (const { start, end, name } of spans) {
      const before = text.slice(offset, start);
      line += before.split("\n").length - 1;
      let code: string;
      do {
        code = `【密钥·${crypto.randomUUID().slice(0, 8)}】`;
      } while (this.values.has(code));
      copy += before + code;
      if (owner) {
        const value = text.slice(start, end);
        added.push({ name: name ?? "", code, owner, line });
        this.values.set(code, {
          expires: Date.now() + ttl,
          bytes: new TextEncoder().encode(value),
          timer: setTimeout(() => this.remove(code), ttl),
        });
        line += value.split("\n").length - 1;
      }
      offset = end;
    }
    if (added.length) this.update([...this.items, ...added]);
    return copy + text.slice(offset);
  }
  bind(draft: object, text: string[], owner: string) {
    if (!this.items.some((x) => x.owner === draft)) return;
    this.update(
      this.items.map((item) =>
        item.owner === draft && text.some((s) => s.includes(item.code)) ? { ...item, owner } : item,
      ),
    );
  }
  take(owner: string, alias: Alias) {
    if (alias.owner !== owner || !this.items.includes(alias)) return;
    const row = this.values.get(alias.code);
    if (!row) return;
    try {
      if (row.expires <= Date.now()) return;
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(row.bytes);
    } finally {
      this.remove(alias.code);
    }
  }
}
const stores = new WeakMap<object, Aliases>();
export function aliasesFor(client: object) {
  let store = stores.get(client);
  if (!store) {
    store = new Aliases();
    stores.set(client, store);
  }
  return store;
}
