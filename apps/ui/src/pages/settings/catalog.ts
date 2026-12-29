import type { AppSettings } from "@olivercode/contracts";
import type { ReactNode } from "react";
import type { IconName } from "../../kit/icons.ts";
import { type Section, sections, words as w } from "./text.ts";

export const navigation: { group: string; items: [Section, IconName][] }[] = [
  {
    group: w.daily,
    items: [
      ["general", "gear"],
      ["look", "look"],
      ["noti", "bell"],
      ["keys", "key"],
      ["remote", "phone"],
    ],
  },
  {
    group: w.work,
    items: [
      ["chat", "msg"],
      ["threads", "list"],
      ["perm", "shield"],
      ["wt", "fork"],
      ["back", "undo"],
      ["diff", "diff"],
      ["project", "folder"],
      ["proj", "folder"],
      ["git", "merge"],
      ["web", "web"],
      ["dev", "phone"],
    ],
  },
  {
    group: w.agents,
    items: [
      ["ai", "spark"],
      ["mcp", "tool"],
      ["voice", "mic"],
      ["issues", "issue"],
      ["vaults", "lock"],
    ],
  },
  {
    group: w.other,
    items: [
      ["arc", "box"],
      ["health", "shield"],
      ["mnt", "tool"],
      ["about", "info"],
    ],
  },
];
export interface SettingRow {
  id: string;
  text: string;
  content: ReactNode;
  target?: string;
}
export interface Group {
  label: string;
  rows: SettingRow[];
}
export type Catalog = Record<Section, Group[]>;

export function sectionOf(section?: string): Section {
  const aliases = new Map<string, Section>([
    ["env", "remote"],
    ["pair", "remote"],
    ["sgen", "general"],
    ["sec", "vaults"],
    ["look/edit", "look"],
    ["sai", "ai"],
    ["saic", "ai"],
    ["addai", "ai"],
    ["ai/import", "ai"],
    ["sfind", "general"],
  ]);
  const name = section?.replace(/^s_/, "") ?? "ai";
  if (name.startsWith("ai/agent/")) return "ai";
  if (aliases.has(name)) return aliases.get(name) ?? "ai";
  return (
    navigation
      .flatMap((group) => group.items)
      .find(([key]) => key === name || `s${key}` === name)?.[0] ?? "general"
  );
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
export function search(catalog: Catalog, query: string) {
  const q = normalize(query);
  return navigation
    .flatMap((group) => group.items)
    .flatMap(([key]) => {
      const rows = catalog[key].flatMap((g) =>
        g.rows.filter((row) => normalize([sections[key], g.label, row.text].join(" ")).includes(q)),
      );
      return rows.length ? [{ key, rows }] : [];
    });
}

type Days = AppSettings["keepBackupsDays" | "keepPreviewDays"];
export const shorter = (old: Days, next: Days) => next !== 0 && (old === 0 || old > next);

export function bytes(value: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  let n = value;
  while (n >= 1024 && index < units.length - 1) {
    n /= 1024;
    index++;
  }
  return `${Number(n.toFixed(1))} ${units[index]}`;
}
