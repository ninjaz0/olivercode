import { randomUUID } from "node:crypto";
import {
  type Handlers,
  type Service,
  ServiceError,
  type TextApi,
  type TextGenerator,
  TextService,
} from "@olivercode/contracts";
import { models, normalize, write } from "./network.ts";

const Stored = TextService.extend({ credential: TextService.shape.revision.optional() });
export const TextStore = Stored.array().max(128);
type Record = ReturnType<typeof Stored.parse>;
type Identity = Pick<Record, "serviceId" | "revision">;
type Vault = (
  request:
    | { action: "get" | "delete"; name: string }
    | { action: "put"; name: string; value: string },
) => Promise<{ storage: "memory" | "encrypted"; value?: string }>;
type Options = {
  initial: Record[];
  save: (records: Record[]) => Promise<void>;
  vault?: Vault;
  demo?: boolean;
};
const publicFields = ({ credential: _, ...record }: Record) => TextService.parse(record);
const name = (id: string) => `text/${id}`;
const auth = (key: string, protocol: TextService["protocol"]) => {
  if ((!key && protocol !== "compatible") || /[^!-~]/.test(key))
    throw new ServiceError("text_auth");
  return key;
};
type Input = Parameters<Handlers<typeof TextApi>["models"]>[0];

export function createText(
  options: Options,
): Service<typeof TextApi> & { generate: TextGenerator } {
  let records = options.initial.map((r) =>
    r.storage === "memory" ? { ...r, storage: "missing" as const } : r,
  );
  const listeners = new Set<Parameters<Service<typeof TextApi>["subscribe"]>[0]>();
  let serial = Promise.resolve();
  const closed = new AbortController();
  const calls = new Map<string, Set<AbortController>>();
  const find = (id: string) => records.find((r) => r.serviceId === id);
  function live() {
    if (closed.signal.aborted) throw new ServiceError("closed");
    if (options.demo) throw new ServiceError("simulation_only");
  }
  function previous(item: Identity) {
    const row = find(item.serviceId);
    if (!row || row.revision !== item.revision) throw new ServiceError("text_changed");
    return row;
  }
  function mutate<T>(work: () => Promise<T>) {
    const job = serial.then(() => {
      live();
      return work();
    });
    serial = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  async function secret(request: Parameters<Vault>[0]) {
    try {
      if (options.vault) return await options.vault(request);
    } catch {}
    throw new ServiceError("text_storage");
  }
  function target(input: Input) {
    const address = normalize(input.address);
    const row = input.previous && previous(input.previous);
    if (row && (row.protocol !== input.protocol || row.address !== address))
      throw new ServiceError("text_address_changed");
    return { address, protocol: input.protocol, row };
  }
  async function credential(row: Record) {
    if (!row.credential) return auth("", row.protocol);
    const result = await secret({ action: "get", name: name(row.credential) });
    // A changed file must not redirect an existing credential.
    const prefix = `${JSON.stringify([row.serviceId, row.protocol, row.address])}\n`;
    if (!result.value?.startsWith(prefix)) throw new ServiceError("text_storage");
    return auth(result.value.slice(prefix.length), row.protocol);
  }
  const forget = (id: string) => secret({ action: "delete", name: name(id) }).catch(() => {});
  async function commit(next: Record[], old?: Record) {
    await options.save(TextStore.parse(next));
    records = next;
    if (old) {
      for (const c of calls.get(old.serviceId) ?? []) c.abort();
      if (old.credential && old.credential !== find(old.serviceId)?.credential)
        await forget(old.credential);
    }
    for (const notify of listeners) notify({ type: "changed" });
  }
  const generate: TextGenerator = async (choice, prompt, signal, claim, outputCharacters) => {
    live();
    const row = find(choice.serviceId);
    if (!row?.enabled || row.modelId !== choice.modelId || row.storage === "missing")
      throw new ServiceError("text_disabled");
    if (normalize(row.address) !== row.address) throw new ServiceError("text_address");
    const controller = new AbortController();
    const active = calls.get(row.serviceId) ?? new Set<AbortController>();
    active.add(controller);
    calls.set(row.serviceId, active);
    try {
      const abort = AbortSignal.any([signal, controller.signal, closed.signal]);
      const key = await credential(row);
      if (key && prompt.includes(key)) throw new ServiceError("text_private");
      if (abort.aborted || find(row.serviceId) !== row || !claim()) return;
      const reply = await write(row, key, row.modelId, prompt, abort, outputCharacters);
      if (!abort.aborted && find(row.serviceId) === row) return reply;
    } finally {
      active.delete(controller);
      if (!active.size) calls.delete(row.serviceId);
    }
  };
  return {
    generate,
    handlers: {
      async list() {
        await serial;
        return records.map(publicFields);
      },
      async models(input) {
        live();
        const endpoint = target(input);
        const key =
          input.key === undefined && endpoint.row
            ? await credential(endpoint.row)
            : auth(input.key ?? "", input.protocol);
        if (input.previous) previous(input.previous);
        const result = await models(
          endpoint,
          key,
          AbortSignal.any([closed.signal, AbortSignal.timeout(30000)]),
        );
        if (input.previous) previous(input.previous);
        return result;
      },
      save(input) {
        return mutate(async () => {
          const { address, row, protocol } = target(input);
          const serviceId = row?.serviceId ?? randomUUID();
          const { modelId, enabled } = input;
          if (
            input.key &&
            [input.name, modelId, address].some((field) => field.includes(input.key ?? ""))
          )
            throw new ServiceError("text_private");
          if (!row && records.length >= 128) throw new ServiceError("text_full");
          const next: Record = {
            serviceId,
            revision: randomUUID(),
            modelId,
            enabled,
            name: input.name,
            address,
            protocol,
            storage: row?.storage ?? "none",
            credential: row?.credential,
          };
          if (input.key !== undefined || !row) {
            const key = auth(input.key ?? "", protocol);
            next.credential = key ? randomUUID() : undefined;
            next.storage = next.credential
              ? (
                  await secret({
                    action: "put",
                    name: name(next.credential),
                    value: `${JSON.stringify([serviceId, protocol, address])}\n${key}`,
                  })
                ).storage
              : "none";
          } else if (row.storage === "missing" && enabled) throw new ServiceError("text_storage");
          try {
            await commit(
              row ? records.map((r) => (r === row ? next : r)) : [...records, next],
              row,
            );
          } catch {
            if (next.credential && next.credential !== row?.credential)
              await forget(next.credential);
            throw new ServiceError("text_storage");
          }
          return publicFields(next);
        });
      },
      remove(input) {
        return mutate(async () => {
          const row = previous(input);
          await commit(
            records.filter((r) => r !== row),
            row,
          );
          return { ok: true as const };
        });
      },
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed.abort();
      await serial;
      listeners.clear();
    },
  };
}
