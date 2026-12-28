import {
  type AppClient,
  type SecretSource,
  ServiceError,
  type VaultSettings,
} from "@olivercode/contracts";

export function vaultsMock(params: URLSearchParams): AppClient["vaults"] {
  const work: SecretSource = {
    kind: "onepassword",
    name: "工作",
    account: "team",
    sourceId: crypto.randomUUID(),
  };
  const personal = { ...work, name: "个人", account: "", sourceId: crypto.randomUUID() };
  const items = (sourceId: string) =>
    ["测试环境", "正式环境", "网站"].map((vault, i) => ({
      sourceId,
      vault,
      title: i === 2 ? "咖啡店网站" : "短信平台",
      vaultId: String(i + 1).repeat(26),
      itemId: String(i + 4).repeat(26),
      field: i === 2 ? "password" : "credential",
    }));
  const state: VaultSettings = {
    revision: 0,
    sources: params.has("emptyVaults") ? [] : [work, personal],
    saved: [],
  };
  if (state.sources.length)
    for (const { vault, title, ...reference } of items(work.sourceId).slice(
      0,
      params.has("unique") ? 1 : 2,
    ))
      state.saved.push({ id: crypto.randomUUID(), name: title, vault, reference });
  const listeners = new Set<() => void>();
  function changed() {
    state.revision++;
    for (const fn of listeners) fn();
    return { ok: true } as const;
  }
  function source(id: string) {
    const entry = state.sources.find((s) => s.sourceId === id);
    if (!entry) throw new ServiceError("vault_removed");
    return entry;
  }
  async function check({ sourceId }: { sourceId: string }) {
    source(sourceId);
    if (params.has("slow")) await new Promise((resolve) => setTimeout(resolve, 600));
    if (params.get("failure") === "vault") throw new ServiceError("vault_unavailable");
    return { ok: true } as const;
  }
  return {
    subscribe(fn) {
      const notify = () => fn({ type: "changed" });
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    async list() {
      return structuredClone(state);
    },
    async revoke({ grantId }) {
      state.grants = state.grants?.filter((g) => g.grantId !== grantId);
      return changed();
    },
    async add({ token: _, ...input }) {
      const entry = { ...input, sourceId: crypto.randomUUID() };
      state.sources.push(entry);
      changed();
      return entry;
    },
    async rename({ sourceId, name }) {
      source(sourceId).name = name;
      return changed();
    },
    async remove({ sourceId, revision }) {
      if (revision !== state.revision) throw new ServiceError("vault_changed");
      state.saved = state.saved.filter((s) => s.reference.sourceId !== sourceId);
      state.sources = state.sources.filter((s) => s.sourceId !== sourceId);
      return changed();
    },
    async save(input) {
      source(input.reference.sourceId);
      state.saved.push({ ...input, id: crypto.randomUUID() });
      return changed();
    },
    async forget({ id }) {
      state.saved = state.saved.filter((s) => s.id !== id);
      return changed();
    },
    probe: check,
    check,
    async items(input) {
      await check(input);
      return items(input.sourceId);
    },
  };
}
