import type { CatalogItem } from "@olivercode/contracts";
import { vendors } from "../../agents/src/vendors/index.ts";
import { piFlags } from "../../agents/src/vendors/pi.ts";
import { distributions, registry } from "./registry.ts";
export const prefix = "custom-registry-";
export function directory(platform: string, source: "registry" | "vendors", query = "") {
  const items: CatalogItem[] =
    source === "vendors"
      ? vendors.map((v) => ({
          sourceId: v.id,
          name: v.name,
          homepage: v.homepage,
          command: [v.command, ...(v.id === "pi" ? piFlags : v.args)].join(" "),
          action: v.script ? ("install" as const) : ("local" as const),
        }))
      : registry.map((item) => {
          const versions = distributions(item.id, platform);
          const pin = versions[0];
          return {
            sourceId: prefix + item.id,
            platform,
            name: item.name,
            version: item.version,
            registryVersions: pin ? versions.map((p) => p.version) : undefined,
            homepage: item.homepage,
            command: pin ? [pin.file, ...pin.args].join(" ") : item.manual,
            source: pin?.source,
            integrity: pin?.sha256,
            action: pin
              ? "install"
              : !item.manual && item.platforms && !item.platforms.includes(platform)
                ? "unsupported"
                : "manual",
          };
        });
  const term = query.trim().toLowerCase();
  return {
    items: items.filter((i) =>
      [i.sourceId, i.name, i.command].some((s) => s?.toLowerCase().includes(term)),
    ),
  };
}
