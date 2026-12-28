import {
  type EnginePort,
  type Handlers,
  type IssueStatus,
  IssuesApi,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { accounts, publicError, type Storage, temporaryVault } from "./accounts.ts";
import { type Drivers, fail, resolve } from "./driver.ts";
import { taskActions } from "./tasks.ts";
import { writes } from "./writes.ts";

export { emptyData, IssueData, type Storage, temporaryVault } from "./accounts.ts";
export {
  accountOf,
  capabilities,
  type Drivers,
  type IssueDriver,
  same,
  scopeOf,
} from "./driver.ts";
export interface IssueOptions {
  storage: Storage;
  engine: EnginePort;
  vault?: Vault;
  drivers: Drivers;
}
type API = typeof IssuesApi;
type Methods = Handlers<API>;
export function createIssueService({
  storage,
  engine,
  vault = temporaryVault(),
  drivers,
}: IssueOptions): Service<API> {
  let closed = false;
  const listeners = new Set<(reload: boolean) => void>();
  function notify(reload: boolean) {
    for (const fn of listeners) {
      try {
        fn(reload);
      } catch {
        /* Independent subscribers. */
      }
    }
  }
  async function trust(projectDir: string) {
    const project = await engine.request({ type: "project", projectDir });
    if (
      project.type !== "project" ||
      !project.trusted ||
      project.missing ||
      project.projectDir !== projectDir
    )
      fail("untrusted_project");
  }
  let tail = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>) {
    const run = tail.then(operation);
    tail = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  const ready = (async () => {
    const store = await accounts(storage, vault, drivers, notify);
    const tasks = taskActions(store, engine, trust);
    await tasks.recover();
    const write = writes(store, trust);
    const ok = { ok: true } as const;
    const methods: Methods = {
      status: (): Promise<IssueStatus> => store.status(),
      connect: (input) => serialize(() => store.connect(input)),
      disconnect: ({ account, revision }) =>
        serialize(async () => {
          await store.remove(account, revision);
          return ok;
        }),
      bind: ({ binding, revision }) =>
        serialize(async () => {
          await trust(binding.projectDir);
          await store.bind(binding, revision);
          return ok;
        }),
      unbind: ({ account, projectDir, revision }) =>
        serialize(async () => {
          await store.remove(account, revision, projectDir);
          return ok;
        }),
      saveView: (view) =>
        serialize(async () => {
          await store.update((d) => {
            d.views = [view, ...d.views.filter((v) => v.name !== view.name)];
          });
          return ok;
        }),
      removeView: ({ name }) =>
        serialize(async () => {
          await store.update((d) => {
            d.views = d.views.filter((v) => v.name !== name);
          });
          return ok;
        }),
      list: ({ filter }) => store.list(filter),
      resolve: async ({ scope, value }) => resolve(scope, store.account(scope), value),
      detail: ({ ref }) => store.read(ref),
      catalog: ({ scope }) => store.catalog(scope),
      plan: write.plan,
      execute: (input) => serialize(() => write.execute(input)),
      recheck: (input) => serialize(() => write.recheck(input)),
      dismiss: ({ planId }) =>
        serialize(async () => {
          await store.update((d) => {
            d.pending = d.pending.filter((p) => p.planId !== planId);
          });
          return ok;
        }),
      preview: tasks.preview,
      start: (input) => serialize(() => tasks.start(input)),
      link: (input) =>
        serialize(async () => {
          await tasks.link(input);
          return ok;
        }),
      unlink: (input) =>
        serialize(async () => {
          await tasks.unlink(input);
          return ok;
        }),
      links: tasks.links,
    };
    return { methods, recover: tasks.recover };
  })().catch(() => undefined);
  const off = engine.subscribe((event) => {
    if (event.type === "task_deleted")
      void serialize(async () => {
        await (await ready)?.recover();
      }).catch(() => {});
  });
  // Validate both sides for in-process tools too. Do not propagate Zod diagnostics or fetch errors.
  const handlers = Object.fromEntries(
    Object.entries(IssuesApi.methods).map(([key, spec]) => [
      key,
      async (raw: unknown) => {
        if (closed) throw new ServiceError("closed");
        const input = spec.input.safeParse(raw);
        if (!input.success) fail("invalid_input");
        const service = (await ready) ?? fail("storage_failed");
        try {
          const method = service.methods[key as keyof Methods];
          return spec.output.parse(await method(input.data as never));
        } catch (error) {
          throw publicError(error);
        }
      },
    ]),
  ) as Methods;
  return {
    handlers,
    subscribe(listener) {
      const fn = (reload: boolean) => listener({ type: "issues_changed", reload });
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async close() {
      closed = true;
      off();
      listeners.clear();
      await ready;
      await tail;
    },
  };
}
