import { parseCss, references } from "@olivercode/appearance";
import { type AppClient, AppearanceAsset, type AppSettings } from "@olivercode/contracts";

export function appearanceMock(current: () => AppSettings): AppClient["appearance"] {
  const assets = new Map<string, AppearanceAsset>();
  return {
    async put(data) {
      const asset = AppearanceAsset.parse(data);
      if (asset.kind === "css") parseCss(asset.value);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(asset)),
      );
      const id = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join(
        "",
      );
      assets.set(id, asset);
      return { id };
    },
    get: async ({ id }) => structuredClone(assets.get(id) ?? null),
    async release({ id }) {
      if (!references(current()).has(id)) assets.delete(id);
      return { ok: true };
    },
    subscribe: () => () => {},
  };
}
