import { randomUUID } from "node:crypto";
import { ServiceError, type SetupAgent } from "@olivercode/contracts";
import type { Program } from "./programs.ts";

// Private engine port. Names are immutable, namespaced references, never supplied by a page.
// put must finish the durable write before returning encrypted. A missing get has no value.
export type VaultRequest =
  { action: "put"; name: string; value: string } | { action: "get" | "delete"; name: string };
export type VaultReply = { storage: "memory" | "encrypted"; value?: string };
export type Vault = (request: VaultRequest) => Promise<VaultReply>;

export function memoryVault(): Vault {
  const values = new Map<string, string>();
  return async (request) => {
    const { name } = request;
    if (request.action === "put") values.set(name, request.value);
    if (request.action === "delete") values.delete(name);
    return { storage: "memory", value: request.action === "get" ? values.get(name) : undefined };
  };
}

function ref(program: Program, key: string, token: string) {
  return `ai/${program.agentId}/${key}/${token}`;
}

export async function storeVariables(
  vault: Vault,
  program: Program,
  patch: Record<string, string | null>,
) {
  const refs = new Map(Object.entries(program.envRefs ?? {}));
  let persistent = true;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      refs.delete(key);
      continue;
    }
    const token = randomUUID();
    const name = ref(program, key, token);
    const saved = await vault({ action: "put", name, value });
    const check = await vault({ action: "get", name });
    if (check.value !== value || check.storage !== saved.storage)
      throw new ServiceError("vault_failed");
    if (saved.storage === "memory") persistent = false;
    refs.set(key, token);
  }
  program.envRefs = Object.fromEntries(refs);
  return persistent;
}

// Never rewrite an old file while even one value only exists in temporary storage.
export async function migrate(list: Program[], vault: Vault, save: () => Promise<void>) {
  const legacy = list.filter((p) => Object.keys(p.env).length);
  if (!legacy.length) return true;
  try {
    let durable = true;
    for (const p of legacy) if (!(await storeVariables(vault, p, p.env))) durable = false;
    if (!durable) return false;
    await save();
    for (const p of legacy) p.env = {};
    return true;
  } catch {
    return false;
  }
}

export async function forget(vault: Vault, old: Program, next?: Program) {
  for (const [key, token] of Object.entries(old.envRefs ?? {})) {
    if (next?.envRefs?.[key] === token) continue;
    await vault({ action: "delete", name: ref(old, key, token) }).catch(() => {});
  }
}

export async function resolveVariables(vault: Vault, p: Program) {
  const env = new Map(Object.entries(p.env));
  const missingEnv: string[] = [];
  let storage: SetupAgent["storage"] = env.size ? "migration_pending" : undefined;
  for (const [key, token] of Object.entries(p.envRefs ?? {})) {
    const entry = await vault({ action: "get", name: ref(p, key, token) }).catch(() => undefined);
    if (entry?.value === undefined) {
      if (!env.has(key)) missingEnv.push(key);
    } else {
      env.set(key, entry.value);
      if (!storage || storage === "encrypted") storage = entry.storage;
    }
  }
  if (missingEnv.length) storage = "missing";
  return { env: Object.fromEntries(env), storage, missingEnv };
}
