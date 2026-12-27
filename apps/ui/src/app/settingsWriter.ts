import type { AppClient, AppSettings } from "@olivercode/contracts";

export function settingsWriter(
  service: Pick<AppClient["settings"], "get" | "set">,
  initial: AppSettings,
  publish: (settings: AppSettings) => void,
) {
  let saved = initial;
  const pending = new Set<{ patch: Partial<AppSettings> }>();
  let tail = Promise.resolve();
  // Apply pending edits over the last confirmed settings. A notification or
  // a late reply must not roll back a newer click while it is being written.
  function sync(base: AppSettings) {
    saved = base;
    let next = base;
    for (const { patch } of pending) next = { ...next, ...patch };
    publish(next);
  }
  function update(patch: Partial<AppSettings>) {
    const entry = { patch };
    pending.add(entry);
    sync(saved);
    const write = tail.then(async () => {
      try {
        saved = await service.set(patch);
      } catch (error) {
        try {
          saved = await service.get({});
        } catch {
          // Both operations can fail during a disconnect. Keep saved, and
          // always report the original write failure to the caller.
        }
        throw error;
      } finally {
        pending.delete(entry);
        sync(saved);
      }
    });
    tail = write.catch(() => {});
    return write;
  }
  return { sync, update };
}
