// Bounded per-window audio cache. No transcript or generated audio is persisted.
export function clipCache(limit = 16 * 1024 * 1024) {
  const values = new Map<string, ArrayBuffer>();
  let bytes = 0;
  function remove(key: string) {
    const old = values.get(key);
    if (old) {
      bytes -= old.byteLength;
      values.delete(key);
    }
    return old;
  }
  return {
    get(key: string) {
      const value = remove(key);
      if (value) {
        values.set(key, value);
        bytes += value.byteLength;
      }
      return value;
    },
    put(key: string, value: ArrayBuffer) {
      remove(key);
      if (value.byteLength > limit) return;
      while (bytes + value.byteLength > limit || values.size >= 32) {
        const first = values.keys().next().value;
        if (first === undefined) break;
        remove(first);
      }
      values.set(key, value);
      bytes += value.byteLength;
    },
    clear() {
      values.clear();
      bytes = 0;
    },
  };
}
export const audioCache = clipCache();
