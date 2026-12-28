import type { AppClient, OutsideApp } from "@olivercode/contracts";

export function outsideMock(): AppClient["outside"] {
  let grants: OutsideApp[] = [];
  const listeners = new Set<() => void>();
  function publish() {
    for (const f of listeners) f();
  }
  return {
    subscribe(fn) {
      const f = () => fn({ type: "outside_changed" });
      listeners.add(f);
      return () => listeners.delete(f);
    },
    async status() {
      return { grants, disabled: false };
    },
    async invite({ name }) {
      const id = crypto.randomUUID();
      grants = [{ id, name, expiresAt: Date.now() + 86400000, activity: [] }, ...grants];
      publish();
      setTimeout(() => {
        grants = grants.map((g) => (g.id === id ? { ...g, client: "本机编辑器" } : g));
        publish();
      }, 3500);
      return {
        id,
        config: JSON.stringify(
          {
            mcpServers: {
              olivercode: {
                command: "olivercode",
                args: ["mcp"],
                env: { OLIVERCODE_MCP_KEY: "模拟配置" },
              },
            },
          },
          null,
          2,
        ),
      };
    },
    async revoke({ id }) {
      grants = grants.filter((g) => g.id !== id);
      publish();
      return { ok: true };
    },
    async decide({ id, projectDir, days, permission }) {
      grants = grants.map((g) =>
        g.id === id
          ? {
              ...g,
              projectDir,
              permission,
              expiresAt: Date.now() + days * 86400000,
              activity: [{ at: Date.now(), name: "list_tasks" }],
            }
          : g,
      );
      publish();
      return { ok: true };
    },
    async access() {
      return {};
    },
    async perform() {
      throw new Error("simulation_only");
    },
  };
}
