import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  AddSource,
  type AutomationScope,
  type SecretReference,
  type SecretSource,
  type Service,
  ServiceError,
  type VaultItem,
  VaultSettings,
  type VaultsApi,
} from "@olivercode/contracts";

export { connectDriver } from "./connect.ts";
export { desktopCLI } from "./onepassword.ts";

export interface Driver {
  setup?(source: SecretSource, token: string): Promise<"memory" | "encrypted">;
  remove?(source: SecretSource): Promise<void>;
  probe(source: SecretSource, signal: AbortSignal): Promise<void>;
  items(source: SecretSource, signal: AbortSignal): Promise<VaultItem[]>;
  // Ownership passes to the engine. There is no value cache.
  read(source: SecretSource, reference: SecretReference, signal: AbortSignal): Promise<Uint8Array>;
}

type Storage = {
  load(): Promise<VaultSettings>;
  save(data: VaultSettings): Promise<void>;
};
const done = { ok: true } as const;
const missing = () => new ServiceError("vault_removed");
export function createVaults(
  storage: Storage,
  drivers: Partial<Record<SecretSource["kind"], Driver>>,
) {
  const shutdown = new AbortController();
  const listeners = new Set<() => void>();
  const authorized = new Map<string, AbortController>();
  const active = new Map<string, AbortController>();
  const jobs = new Set<Promise<unknown>>();
  let serial = Promise.resolve();
  let current: VaultSettings | undefined;
  // Lazy load: a broken configuration should not prevent opening the rest of the app.
  let loading: Promise<VaultSettings> | undefined;
  async function load() {
    if (current) return current;
    loading ??= storage
      .load()
      .then((data) => VaultSettings.parse(data))
      .finally(() => {
        loading = undefined;
      });
    current ??= await loading;
    return current;
  }
  function write<T>(change: (next: VaultSettings) => T) {
    const result = serial.then(async () => {
      if (shutdown.signal.aborted) throw missing();
      const next = structuredClone(await load());
      const answer = change(next);
      next.revision++;
      await storage.save(VaultSettings.parse(next));
      current = next;
      for (const [id, controller] of active) {
        if (!next.sources.some((s) => s.sourceId === id)) {
          controller.abort();
          active.delete(id);
        }
      }
      for (const [id, controller] of authorized) {
        if (!next.grants?.some((g) => g.grantId === id)) {
          controller.abort();
          authorized.delete(id);
        }
      }
      for (const notify of listeners) notify();
      return answer;
    });
    serial = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  function source(data: VaultSettings, id: string) {
    const found = data.sources.find((s) => s.sourceId === id);
    if (!found) throw missing();
    return found;
  }
  function perform<T>(
    id: string,
    work: (driver: Driver, source: SecretSource, signal: AbortSignal) => Promise<T>,
    parent?: AbortSignal,
  ) {
    const result = (async () => {
      await serial;
      const info = source(await load(), id);
      const control = active.get(id) ?? new AbortController();
      active.set(id, control);
      const signal = AbortSignal.any([
        shutdown.signal,
        control.signal,
        ...(parent ? [parent] : []),
      ]);
      const driver = drivers[info.kind];
      if (!driver) throw new ServiceError("simulation_only");
      if (signal.aborted) throw new ServiceError("cancelled");
      try {
        const value = await work(driver, info, signal);
        if (!signal.aborted) return value;
        if (value instanceof Uint8Array) value.fill(0);
      } catch (error) {
        if (!signal.aborted) {
          if (
            error instanceof ServiceError &&
            ["vault_timeout", "vault_missing"].includes(error.code)
          )
            throw new ServiceError(error.code);
          throw new ServiceError("vault_unavailable");
        }
      }
      throw control.signal.aborted ? missing() : new ServiceError("cancelled");
    })().finally(() => {
      jobs.delete(result);
    });
    jobs.add(result);
    return result;
  }
  const resolve = (ref: SecretReference, signal?: AbortSignal) =>
    perform(ref.sourceId, (driver, info, stop) => driver.read(info, ref, stop), signal);
  function revoke({ grantId }: { grantId: string }) {
    return write((next) => {
      next.grants = next.grants?.filter((g) => g.grantId !== grantId);
      return done;
    });
  }
  const service: Service<typeof VaultsApi> = {
    handlers: {
      async list() {
        await serial;
        return structuredClone(await load());
      },
      revoke,
      async add(input) {
        const { token, ...config } = AddSource.parse(input);
        const entry: SecretSource = { ...config, sourceId: randomUUID() };
        const driver = drivers[entry.kind];
        if (token) {
          if (!driver?.setup) throw new ServiceError("simulation_only");
          entry.storage = await driver.setup(entry, token);
        }
        try {
          return await write((next) => {
            next.sources.push(entry);
            return { ...entry };
          });
        } catch (error) {
          await driver?.remove?.(entry).catch(() => {});
          throw error;
        }
      },
      rename: ({ sourceId, name }) =>
        write((next) => {
          source(next, sourceId).name = name;
          return done;
        }),
      async remove({ sourceId, revision }) {
        const old = await write((next) => {
          if (next.revision !== revision) throw new ServiceError("vault_changed");
          const entry = source(next, sourceId);
          if (next.grants)
            next.grants = next.grants.filter((g) => g.reference.sourceId !== sourceId);
          next.sources = next.sources.filter((s) => s.sourceId !== sourceId);
          next.saved = next.saved.filter((s) => s.reference.sourceId !== sourceId);
          return entry;
        });
        await drivers[old.kind]?.remove?.(old).catch(() => {});
        return done;
      },
      save: ({ name, vault, reference }) =>
        write((next) => {
          source(next, reference.sourceId);
          next.saved.push({ id: randomUUID(), name, vault, reference: { ...reference } });
          return done;
        }),
      forget: ({ id }) =>
        write((next) => {
          next.saved = next.saved.filter((s) => s.id !== id);
          return done;
        }),
      probe: ({ sourceId }) =>
        perform(sourceId, async (d, s, signal) => {
          await d.probe(s, signal);
          return done;
        }),
      items: ({ sourceId }) => perform(sourceId, (d, s, signal) => d.items(s, signal)),
      async check(reference) {
        const bytes = await resolve(reference);
        bytes.fill(0);
        return done;
      },
    },
    subscribe(listener) {
      const notify = () => listener({ type: "changed" });
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    async close() {
      shutdown.abort();
      for (const controller of active.values()) controller.abort();
      active.clear();
      for (const c of authorized.values()) c.abort();
      authorized.clear();
      listeners.clear();
      await Promise.allSettled([serial, ...jobs]);
    },
  };
  async function take(reference: SecretReference, signal: AbortSignal) {
    const bytes = await resolve(reference, signal);
    const invalidated = active.get(reference.sourceId)?.signal;
    if (!invalidated || invalidated.aborted || signal.aborted) {
      bytes.fill(0);
      throw missing();
    }
    return { bytes, invalidated };
  }
  function dedicated(data: VaultSettings, ref: SecretReference) {
    const entry = source(data, ref.sourceId);
    if (entry.kind !== "connect" || !entry.unattended) throw missing();
  }
  function authorize(scope: AutomationScope, reference: SecretReference, valid: () => boolean) {
    return write((next) => {
      dedicated(next, reference);
      if (!valid()) throw missing();
      const grantId = randomUUID();
      next.grants = [
        ...(next.grants ?? []).filter((g) => !isDeepStrictEqual(scope, g.scope)),
        { grantId, scope, reference },
      ];
      return grantId;
    });
  }
  async function automatic(scope: AutomationScope, signal: AbortSignal) {
    await serial;
    const data = await load();
    const grant = data.grants?.find((g) => isDeepStrictEqual(g.scope, scope));
    if (!grant) return;
    dedicated(data, grant.reference);
    const control = authorized.get(grant.grantId) ?? new AbortController();
    authorized.set(grant.grantId, control);
    const material = await take(grant.reference, AbortSignal.any([signal, control.signal]));
    return {
      bytes: material.bytes,
      invalidated: AbortSignal.any([material.invalidated, control.signal]),
    };
  }
  return { ...service, resolve, take, authorize, automatic, revoke };
}
