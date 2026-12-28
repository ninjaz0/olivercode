import type { DraftBody, DraftResult, EnginePort } from "@olivercode/contracts";

type Payload = { body: DraftBody; images?: { id: string; data: string }[] };
const dirty = new WeakMap<EnginePort, Set<Autosave>>();
const preparing = new WeakMap<EnginePort, Set<Promise<unknown>>>();
const listeners = new WeakMap<EnginePort, Set<() => void>>();
export function onPendingDrafts(engine: EnginePort, notify: () => void) {
  const callbacks = listeners.get(engine) ?? new Set<() => void>();
  listeners.set(engine, callbacks);
  callbacks.add(notify);
  return () => {
    callbacks.delete(notify);
  };
}
export function pendingDrafts(engine: EnginePort) {
  return !!(dirty.get(engine)?.size || preparing.get(engine)?.size);
}
function changed(engine: EnginePort) {
  for (const cb of listeners.get(engine) ?? []) cb();
}
export function prepare<T>(engine: EnginePort, operation: Promise<T>) {
  const set = preparing.get(engine) ?? new Set<Promise<unknown>>();
  preparing.set(engine, set);
  set.add(operation);
  changed(engine);
  const done = () => {
    set.delete(operation);
    changed(engine);
  };
  operation.then(done, done);
  return operation;
}
export async function flushDrafts(engine: EnginePort) {
  while (pendingDrafts(engine)) {
    await Promise.allSettled(preparing.get(engine) ?? []);
    const saved = await Promise.all([...(dirty.get(engine) ?? [])].map((d) => d.flush()));
    if (!saved.every(Boolean)) return false;
  }
  return true;
}

// One writer per slot. Keep the revision we actually read, including across timeout or
// conflict. Retrying an old window must never take ownership of a newer revision.
export class Autosave {
  private engine: EnginePort;
  private slot: { type: "draft"; key: string; taskId?: string };
  private snapshot: () => Payload;
  private status: (failed: boolean) => void;
  private known = new Set<string>();
  private version = 0;
  private saved = 0;
  private revision?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;
  readonly ready: Promise<void>;
  constructor(
    engine: EnginePort,
    taskId: string | undefined,
    key: string,
    snapshot: () => Payload,
    restore: (result: DraftResult, edited: boolean) => void,
    status: (failed: boolean) => void,
  ) {
    this.engine = engine;
    this.slot = { type: "draft", key, taskId };
    this.snapshot = snapshot;
    this.status = status;
    this.ready = Promise.resolve()
      .then(async () => {
        const r = await engine.request(this.slot);
        if (r.type !== "draft") throw new Error("draft");
        if (r.body) restore(r, this.version > 0);
        this.known = new Set(r.images?.map((i) => i.id));
        this.revision = r.revision;
      })
      .catch(() => status(true));
  }
  private cancelled = false;
  cancel() {
    this.cancelled = true;
    clearTimeout(this.timer);
    dirty.get(this.engine)?.delete(this);
    changed(this.engine);
  }
  change() {
    this.version++;
    const set = dirty.get(this.engine) ?? new Set<Autosave>();
    dirty.set(this.engine, set);
    if (!set.has(this)) {
      set.add(this);
      changed(this.engine);
    }
    this.timer ??= setTimeout(() => void this.flush(), 220);
  }
  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.ready;
    if (this.cancelled) return true;
    if (this.writing) return this.writing;
    if (this.saved === this.version) return true;
    this.writing = this.drain()
      .catch(() => {
        if (this.cancelled) return true;
        this.status(true);
        return false;
      })
      .finally(() => {
        this.writing = undefined;
      });
    return this.writing;
  }
  private async drain() {
    while (!this.cancelled && this.version !== this.saved) {
      if (this.revision === undefined) return false;
      const version = this.version;
      const { body, images = [] } = this.snapshot();
      const result = await this.engine.request({
        ...this.slot,
        write: {
          revision: this.revision,
          body,
          images: images.filter((i) => !this.known.has(i.id)),
        },
      });
      if (result.type !== "draft" || result.conflict) throw new Error("conflict");
      this.known = new Set(images.map((i) => i.id));
      this.revision = result.revision;
      this.saved = version;
    }
    dirty.get(this.engine)?.delete(this);
    changed(this.engine);
    this.status(false);
    return true;
  }
}
