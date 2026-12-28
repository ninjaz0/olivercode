import { type SecretSource, ServiceError, serviceAddress, VaultItem } from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { z } from "zod";
import type { Driver } from "./index.ts";

const key = (s: SecretSource) => `connect/${s.sourceId}`;
const id = VaultItem.shape.vaultId;
const summary = z.object({
  id,
  title: z.string().min(1),
  category: z.string().optional(),
  trashed: z.boolean().optional(),
});
const list = z.array(z.object({ id, name: z.string().min(1) }));
const item = summary.extend({
  vault: z.object({ id }),
  fields: z.array(
    z.object({ id: z.string(), label: z.string().optional(), value: z.string().optional() }),
  ),
});
const failed = () => new ServiceError("vault_unavailable");

export function connectDriver(vault: Vault, allowed: () => boolean): Driver {
  async function get(s: SecretSource, path: string, signal: AbortSignal) {
    const address = serviceAddress.parse(s.address);
    const raw = (await vault({ action: "get", name: key(s) })).value;
    if (!raw || !allowed()) throw failed();
    const record = z.object({ address: z.string(), token: z.string() }).parse(JSON.parse(raw));
    if (record.address !== address) throw failed();
    const url = new URL(address);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/vaults${path}`;
    const response = await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${record.token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw failed();
    }
    return { data: (await response.json()) as unknown, token: record.token };
  }
  return {
    async setup(source, token) {
      if (
        !allowed() ||
        !source.address ||
        !token ||
        [source.name, source.address].some((v) => v.includes(token))
      )
        throw failed();
      const saved = await vault({
        action: "put",
        name: key(source),
        value: JSON.stringify({ address: source.address, token }),
      });
      return saved.storage;
    },
    async remove(source) {
      await vault({ action: "delete", name: key(source) });
    },
    async probe(s, signal) {
      list.parse((await get(s, "", signal)).data);
    },
    async items(s, signal) {
      const out: VaultItem[] = [];
      const response = await get(s, "", signal);
      for (const vault of list.parse(response.data)) {
        const { data, token } = await get(s, `/${vault.id}/items`, signal);
        for (const i of z.array(summary).parse(data)) {
          if (i.trashed || [vault.name, i.title, vault.id, i.id].some((v) => v.includes(token)))
            continue;
          out.push({
            sourceId: s.sourceId,
            vaultId: vault.id,
            itemId: i.id,
            vault: vault.name,
            title: i.title,
            field: i.category === "LOGIN" ? "password" : "credential",
          });
        }
      }
      return out;
    },
    async read(s, ref, signal) {
      const { data } = await get(
        s,
        `/${id.parse(ref.vaultId)}/items/${id.parse(ref.itemId)}`,
        signal,
      );
      const entry = item.parse(data);
      if (entry.trashed || entry.vault.id !== ref.vaultId || entry.id !== ref.itemId)
        throw failed();
      const matches = entry.fields.filter((f) => f.id === ref.field);
      const fields = matches.length ? matches : entry.fields.filter((f) => f.label === ref.field);
      if (fields.length !== 1 || !fields[0]?.value) throw failed();
      return Buffer.from(fields[0].value);
    },
  };
}
