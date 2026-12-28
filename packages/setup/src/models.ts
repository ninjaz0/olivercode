import {
  type ConfigOption,
  type ModelChoice,
  ServiceError,
  type SetupModel,
} from "@olivercode/contracts";
import type { Program } from "./programs.ts";

export type Report = {
  models: { id: string; name: string }[];
  projectDir?: string;
  checkedAt: number;
  stale?: boolean;
};
export function modelList(p: Program, report?: Report): SetupModel[] {
  const actual = new Map(report?.models.map((m) => [m.id, m]));
  const order = new Map(p.models?.map((m) => [m.id, m]));
  for (const id of actual.keys()) if (!order.has(id)) order.set(id, { id });
  return [...order.values()].map((choice) => {
    const m = actual.get(choice.id);
    return {
      ...choice,
      name: choice.label ?? m?.name ?? choice.id,
      source: m ? "local" : "manual",
      verification: m ? (report?.stale ? "stale" : "reported") : "pending",
      checkedAt: m ? report?.checkedAt : undefined,
      projectDir: m ? report?.projectDir : undefined,
    };
  });
}

export function validateModels(models: ModelChoice[]) {
  const ids = new Set<string>();
  for (const { id, label } of models) {
    if (
      ids.has(id) ||
      !id.trim() ||
      id !== id.trim() ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(id + (label ?? "")) ||
      (label?.length ?? 0) > 128
    )
      throw new ServiceError("invalid_model");
    ids.add(id);
  }
}

// Keep vendor IDs and leave untouched options grouped. Preferences can remove/reorder choices,
// but can never create one. The actual default is applied on new sessions only.
export function displayOptions(
  options: ConfigOption[],
  choices: ModelChoice[],
  defaultId?: string,
  fallbackId?: string,
) {
  if (!choices.length && !defaultId) return options;
  const prefs = new Map(choices.map((m, i) => [m.id, { ...m, i }]));
  return options.map((option): ConfigOption => {
    if (option.category !== "model" || option.type !== "select") return option;
    // A cross-group rank is represented as a flat list, with the original vendor IDs.
    const entries = option.options
      .flatMap((item) => {
        if (typeof item.value === "string") return [{ value: item.value, name: item.name }];
        if (!Array.isArray(item.options)) return [];
        return item.options.flatMap((c) =>
          c &&
          typeof c === "object" &&
          !Array.isArray(c) &&
          typeof c.value === "string" &&
          typeof c.name === "string"
            ? [{ value: c.value, name: c.name }]
            : [],
        );
      })
      .filter((c) => !prefs.get(c.value)?.hidden)
      .sort(
        (a, b) =>
          Number(!!prefs.get(b.value)?.favorite) - Number(!!prefs.get(a.value)?.favorite) ||
          (prefs.get(a.value)?.i ?? Infinity) - (prefs.get(b.value)?.i ?? Infinity),
      )
      .map((c) => ({ ...c, name: prefs.get(c.value)?.label ?? c.name }));
    return {
      ...option,
      options: entries,
      currentValue:
        defaultId && entries.some((c) => c.value === defaultId)
          ? defaultId
          : defaultId && fallbackId && entries.some((c) => c.value === fallbackId)
            ? fallbackId
            : option.currentValue,
    };
  });
}
