import type { AppClient, TextService } from "@olivercode/contracts";

// The demo keeps fake records only. Never keep a password or contact a server here.
export function textMock(): AppClient["text"] & {
  enabled: (id: string, model: string) => boolean;
} {
  const rows = new Map<string, TextService>();
  const listeners = new Set<(e: { type: "changed" }) => void>();
  const notify = () => {
    for (const send of listeners) send({ type: "changed" });
  };
  return {
    enabled: (id, model) => !!rows.get(id)?.enabled && rows.get(id)?.modelId === model,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async list() {
      return [...rows.values()];
    },
    async save({ previous, key, ...fields }) {
      const serviceId = previous?.serviceId ?? crypto.randomUUID();
      const storage =
        key === undefined ? (rows.get(serviceId)?.storage ?? "none") : key ? "memory" : "none";
      const row = { ...fields, serviceId, revision: crypto.randomUUID(), storage };
      rows.set(serviceId, row);
      notify();
      return row;
    },
    async models() {
      return ["local-mini", "writer-small"];
    },
    async remove({ serviceId }) {
      rows.delete(serviceId);
      notify();
      return { ok: true };
    },
  };
}
