// Stands in for a service whose made-up version is not written yet. Every call fails loudly.
export function missing<T extends object>(name: string, have: Partial<T> = {}): T {
  return new Proxy(have, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      if (key === "subscribe") return () => () => {};
      return async () => {
        throw new Error(`mock_missing: ${name}.${String(key)}`);
      };
    },
  }) as T;
}
