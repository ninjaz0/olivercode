// Batch 1 seam. Replace these four factories with the imports from the owning
// packages at integration. No auto-discovery of programs, terminals or accounts.
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import {
  FilesApi,
  type Handlers,
  type Service,
  type ServiceDef,
  ServiceError,
  SetupApi,
  TerminalApi,
  ToolsApi,
} from "@olivercode/contracts";

type MaybeAsync<T> = T | Promise<T>;
interface ProjectAccess {
  isTrusted(projectDir: string): Promise<boolean>;
}
export interface Factories {
  createFiles(
    options: ProjectAccess & { scratchDir: string },
  ): MaybeAsync<Service<typeof FilesApi>>;
  createTerminals(options: ProjectAccess): MaybeAsync<Service<typeof TerminalApi>>;
  createTools(options: {
    dataDir: string;
    builtinDir: string;
  }): MaybeAsync<Service<typeof ToolsApi>>;
  createSetup(options: { dataDir: string }): MaybeAsync<Service<typeof SetupApi>>;
}

function pending<S extends ServiceDef>(api: S, overrides: Partial<Handlers<S>>): Service<S> {
  const handlers = Object.fromEntries(
    Object.keys(api.methods).map((key) => [
      key,
      async () => {
        throw new ServiceError("not_implemented");
      },
    ]),
  );
  return {
    handlers: Object.assign(handlers, overrides) as Handlers<S>,
    subscribe: () => () => {},
    async close() {},
  };
}

export const temporaryFactories: Factories = {
  createFiles({ scratchDir }) {
    return pending(FilesApi, {
      async makeScratch() {
        await mkdir(scratchDir, { recursive: true, mode: 0o700 });
        return { projectDir: await mkdtemp(join(scratchDir, "task-")) };
      },
    });
  },
  createTerminals: () => pending(TerminalApi, { list: async () => ({ terminals: [] }) }),
  createTools: () => pending(ToolsApi, { list: async () => ({ tools: [] }) }),
  createSetup: () => {
    const status = async () => ({
      agents: [
        {
          agentId: "test",
          name: "模拟 AI",
          source: "builtin" as const,
          enabled: true,
          state: "ready" as const,
        },
      ],
    });
    return pending(SetupApi, { status, refresh: status });
  },
};
