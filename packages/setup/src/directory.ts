import type { CatalogItem } from "@olivercode/contracts";
import { vendors } from "../../agents/src/vendors/index.ts";
import { pins, registry } from "./registry.ts";
export const prefix = "custom-registry-";
export function directory(platform: string, source: "registry" | "vendors", query = "") {
  const items: CatalogItem[] =
    source === "vendors"
      ? vendors.map((v) => ({
          sourceId: v.id,
          name: v.name,
          homepage: v.homepage,
          command: [v.command, ...v.args].join(" "),
          action: v.script ? ("install" as const) : ("local" as const),
        }))
      : registry.map((item) => {
          const pin = pins.find((p) => p.platform === platform && p.id === item.id);
          return {
            sourceId: prefix + item.id,
            platform,
            name: item.name,
            version: item.version,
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
  if (source === "vendors")
    items.splice(9, 0, {
      sourceId: "pi",
      name: "Pi",
      homepage: "https://github.com/earendil-works/pi",
      action: "manual",
    });
  const term = query.trim().toLowerCase();
  return {
    items: items.filter((i) =>
      [i.sourceId, i.name, i.command].some((s) => s?.toLowerCase().includes(term)),
    ),
  };
}
