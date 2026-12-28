import type { AppClient, BalanceStatus } from "@olivercode/contracts";
export function balancesMock(): AppClient["balances"] {
  const state: BalanceStatus = { sources: [], rows: [] };
  const listeners = new Set<() => void>();
  function emit() {
    state.rows = state.sources
      .filter((s) => s.enabled)
      .map((s) => ({
        sourceId: s.sourceId,
        name: s.name,
        account: s.sourceId,
        window: "本月余额",
        at: Date.now(),
        remaining: 68.4,
        unit: "USD",
        uncertain: false,
      }));
    for (const notify of listeners) notify();
    return {};
  }
  return {
    async list() {
      return structuredClone(state);
    },
    async save({ draft, value, sourceId = crypto.randomUUID() }) {
      state.sources = state.sources.filter((s) => s.sourceId !== sourceId);
      state.sources.push({
        ...draft,
        sourceId,
        busy: false,
        storage: value ? "encrypted" : undefined,
      });
      emit();
      return { sourceId };
    },
    async refresh() {
      return emit();
    },
    async enable({ sourceId, enabled }) {
      state.sources = state.sources.map((s) => (s.sourceId === sourceId ? { ...s, enabled } : s));
      return emit();
    },
    async remove({ sourceId }) {
      state.sources = state.sources.filter((s) => s.sourceId !== sourceId);
      return emit();
    },
    subscribe(fn) {
      const f = () => fn({ type: "balances_changed" });
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}
