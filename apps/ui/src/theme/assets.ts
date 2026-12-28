import { parseCss } from "@olivercode/appearance";
import {
  type AppClient,
  type Appearance,
  type AppearanceAsset,
  assetId,
  type ThemeFile,
} from "@olivercode/contracts";

export interface Resources {
  themes: Map<string, ThemeFile>;
  picture?: { id: string; data: string };
  advanced?: { id: string; source: string };
  css?: { id: string; source: string; values: Record<string, string> };
  missing: string[];
}
const cache = new WeakMap<AppClient, Resources>();
// Bridge the optimistic settings render and the asynchronous resource read.
// Keep at most one validated, just-written theme per app.
const fresh = new WeakMap<AppClient, { id: string; theme: ThemeFile }>();
export function newTheme(client: AppClient, id: string) {
  const saved = fresh.get(client);
  return saved?.id === id ? saved.theme : undefined;
}
export const initialResources = (client: AppClient) =>
  cache.get(client) ?? { themes: new Map<string, ThemeFile>(), missing: [] };
export async function prepareResources(client: AppClient, appearance: Appearance = {}) {
  const assets = await readResources(client, appearance);
  cache.set(client, assets);
}
export async function readResources(
  client: AppClient,
  a: Appearance,
  old?: Resources,
): Promise<Resources> {
  const assets: Resources = { themes: new Map(), missing: [] };
  const ids = new Set([
    a.light,
    a.dark,
    ...(a.library ?? []),
    a.previous?.light,
    a.previous?.dark,
    a.picture,
    a.css,
    a.advancedCss,
  ]);
  await Promise.all(
    [...ids].map(async (id) => {
      if (!id || !assetId.safeParse(id).success) return;
      const theme = old?.themes.get(id);
      if (theme) {
        assets.themes.set(id, theme);
        return;
      }
      if (old?.picture?.id === id) {
        assets.picture = old.picture;
        return;
      }
      if (old?.advanced?.id === id) {
        assets.advanced = old.advanced;
        return;
      }
      if (old?.css?.id === id) {
        assets.css = old.css;
        return;
      }
      try {
        const item = await client.appearance.get({ id });
        if (item?.kind === "theme") assets.themes.set(id, item.value);
        else if (item?.kind === "picture" && id === a.picture)
          assets.picture = { id, data: `data:image/jpeg;base64,${item.value}` };
        else if (item?.kind === "advanced" && id === a.advancedCss)
          assets.advanced = { id, source: item.value };
        else if (item?.kind === "css" && id === a.css)
          assets.css = { id, source: item.value, values: parseCss(item.value) };
        else assets.missing.push(id);
      } catch {
        assets.missing.push(id);
      }
    }),
  );
  return assets;
}
// Publish the new reference only after the asset is durable. Never release
// the old asset until the preference write has been acknowledged.
export async function storeAsset(
  client: AppClient,
  asset: AppearanceAsset,
  save: (id: string) => Promise<boolean>,
  previous?: string,
) {
  const { id } = await client.appearance.put(asset);
  if (asset.kind === "theme") fresh.set(client, { id, theme: asset.value });
  let saved = false;
  try {
    saved = await save(id);
    return saved;
  } finally {
    if (!saved && fresh.get(client)?.id === id) fresh.delete(client);
    const unused = saved ? previous : id;
    if (unused && assetId.safeParse(unused).success && (!saved || unused !== id))
      await client.appearance.release({ id: unused }).catch(() => {});
  }
}
export async function readText(file: File) {
  if (!file.size || file.size > 524288) throw new Error("size");
  return file.text();
}
export function base64(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x4000)
    raw += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  return btoa(raw);
}
export const forgetResources = (client: AppClient) => cache.delete(client);
