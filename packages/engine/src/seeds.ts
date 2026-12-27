import type { Store } from "./store.ts";

export interface SeedHooks {
  releaseSeed?: (seedId: string) => Promise<void>;
  // Startup only, before the desktop accepts new tool preparations.
  listSeeds?: () => Promise<readonly string[]>;
}

// A claim is retained while a user can still retry an uninstalled seed.
// Commit the last owner's release intent with the turn, then call the
// toolbox outside the transaction. Failed releases survive shutdown.
export class SeedStorage {
  private readonly db: Store;
  private readonly hooks: SeedHooks;
  private readonly releasing = new Map<string, Promise<void>>();
  constructor(db: Store, hooks: SeedHooks) {
    this.db = db;
    this.hooks = hooks;
  }
  assign(taskId: string, seedId?: string) {
    const { db } = this;
    const previous = db.get("seedClaims", taskId)?.seedId;
    if (previous === seedId) return;
    if (seedId && this.releasing.has(seedId)) throw new Error("seed_unavailable");
    if (previous) {
      db.remove("seedClaims", taskId);
      if (!db.all("seedClaims").some((c) => c.seedId === previous)) {
        db.put("seedReleases", previous, { seedId: previous });
        queueMicrotask(() => this.release(previous));
      }
    }
    if (seedId) {
      db.remove("seedReleases", seedId);
      db.put("seedClaims", taskId, { taskId, seedId });
    }
  }
  async recover() {
    const { db, hooks } = this;
    let inventory: Set<string> | undefined;
    if (hooks.listSeeds && hooks.releaseSeed) {
      try {
        inventory = new Set(await hooks.listSeeds());
      } catch {
        /* An offline toolbox must not prevent startup. */
      }
    }
    db.transaction(() => {
      // Pre-existing stores may have only the turn plan, with no claims.
      for (const task of db.all("tasks")) {
        const head = db.get("turns", task.turnId);
        if (
          head?.plan.seedId &&
          !head.plan.seedFolder &&
          !head.turn.sessionId &&
          !db.get("contexts", task.taskId)
        )
          this.assign(task.taskId, head.plan.seedId);
      }
      if (inventory) {
        for (const { seedId } of db.all("seedClaims")) inventory.delete(seedId);
        // A crash after physical deletion can leave an obsolete receipt.
        for (const { seedId } of db.all("seedReleases"))
          if (!inventory.has(seedId)) db.remove("seedReleases", seedId);
        for (const seedId of inventory) db.put("seedReleases", seedId, { seedId });
      }
    });
    await this.retry();
  }
  private release(id: string) {
    const { db, hooks } = this;
    const release = hooks.releaseSeed;
    const running = this.releasing.get(id);
    if (running || !release || !db.get("seedReleases", id)) return running;
    const job = Promise.resolve()
      .then(() => release(id))
      .then(() => db.transaction(() => db.remove("seedReleases", id)))
      .catch(() => {
        /* Retry on startup or explicit cleanup. */
      })
      .finally(() => this.releasing.delete(id));
    this.releasing.set(id, job);
    return job;
  }
  async retry() {
    for (const { seedId } of this.db.all("seedReleases")) await this.release(seedId);
    await this.settled();
  }
  async settled() {
    await Promise.all(this.releasing.values());
  }
}
