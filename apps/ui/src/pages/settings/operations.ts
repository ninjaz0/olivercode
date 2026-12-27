import type { Command, EnginePort } from "@olivercode/contracts";

export function baseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

export function pathKey(path: string) {
  if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return path.replace(/\/+$/, "") || "/";
  return path
    .replaceAll("/", "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "")
    .replace(/\\+$/, "")
    .toLowerCase();
}

type WithoutId<T> = T extends Command ? Omit<T, "commandId"> : never;
export async function issue(
  engine: EnginePort,
  command: WithoutId<Command>,
  commandId = String(crypto.randomUUID()),
) {
  const response = await engine.request({ ...command, commandId });
  if (
    response.type !== "receipt" ||
    response.commandId !== commandId ||
    (response.status !== "done" && response.status !== "accepted")
  ) {
    throw new Error(response.type === "receipt" ? response.error : "invalid_receipt");
  }
  return response;
}

// The grid and the waiting list share the very same entry object. Keep a successful
// reply locked until the store replaces that entry, even if the event arrives late.
export class Operation {
  private busy = false;
  private readonly listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  pending = () => this.busy;
  private change(busy: boolean) {
    this.busy = busy;
    for (const listener of this.listeners) listener();
  }
  async run(work: () => Promise<unknown>, once = false) {
    if (this.busy) return false;
    this.change(true);
    try {
      await work();
    } catch (error) {
      this.change(false);
      throw error;
    }
    if (!once) this.change(false);
    return true;
  }
}

const operations = new WeakMap<object, Operation>();
export function operationFor(owner: object) {
  let op = operations.get(owner);
  if (!op) {
    op = new Operation();
    operations.set(owner, op);
  }
  return op;
}
