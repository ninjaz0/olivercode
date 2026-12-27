import {
  Blank,
  type BlankType,
  type BlankValues,
  blankNames,
  fillPrompts,
  ServiceError,
  type Tool,
  type ToolFile,
  ToolManifest,
} from "@olivercode/contracts";
import type { CompletedTask } from "./openAsTool.ts";
import { t } from "./text.ts";

export type Addition = { path: string; source: string; folder: boolean };
export interface Draft {
  editId: string;
  toolId?: string;
  source?: Tool["source"];
  manifest: ToolManifest;
  files: ToolFile[];
  additions: Addition[];
  removals: string[];
  values: BlankValues;
  dirty: boolean;
  // During a rename the IME may temporarily leave just an empty pair of braces.
  renaming?: { index: number; blank: Blank; value?: string | boolean };
}
export const basename = (path: string) => path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
export const normalizeLines = (value: string) => value.replace(/\r\n?/g, "\n");
export function blanksOf(manifest: ToolManifest) {
  return blankNames(manifest.prompts)
    .slice(0, 41)
    .map(
      (name) => manifest.blanks.find((b) => b.name === name) ?? Blank.parse({ name, type: "text" }),
    );
}
export function draftOf(tool?: Tool, task?: CompletedTask): Draft {
  const manifest = tool
    ? structuredClone(tool.manifest)
    : ToolManifest.parse({
        version: 1,
        name: "_",
        description: task ? t.fromTask : "",
        category: "office",
        icon: "spark",
        prompts: [""],
        defaults: { agentId: task?.agentId || "claude", permission: task?.permission || "ask" },
      });
  if (!tool) {
    manifest.name = task?.title.slice(0, 40).toWellFormed() ?? "";
    manifest.prompts = [task?.text ?? ""];
  }
  manifest.prompts = manifest.prompts.map(normalizeLines);
  manifest.blanks = blanksOf(manifest);
  return {
    editId: crypto.randomUUID(),
    toolId: tool?.toolId,
    source: tool?.source,
    manifest,
    files: tool?.files ?? [],
    additions: [],
    removals: [],
    values: {},
    dirty: !!task,
  };
}
export function setType(blank: Blank, type: BlankType) {
  if (type === blank.type) return blank;
  const options = type === "pick" && !blank.options.length ? [t.option1, t.option2] : blank.options;
  const value =
    type === "switch"
      ? "true"
      : type === "pick"
        ? (options[0] ?? "")
        : blank.type === "switch" || type === "file"
          ? ""
          : blank.value;
  return { ...blank, type, options, value };
}

export function changePrompts(draft: Draft, prompts: string[], insert?: Blank): Draft {
  const previous = draft.manifest.blanks;
  const names = blankNames(prompts).slice(0, 41);
  const removed = previous.filter((b) => !names.includes(b.name));
  const added = names.filter((name) => !previous.some((b) => b.name === name));
  const values = { ...draft.values };
  let renaming = draft.renaming;
  if (removed.length === 1 && removed[0]) {
    const blank = removed[0];
    renaming = {
      blank,
      index: previous.indexOf(blank),
      value: Object.hasOwn(values, blank.name) ? values[blank.name] : undefined,
    };
  }
  for (const old of removed) delete values[old.name];
  const blanks = names.map((name, i) => {
    const existing = previous.find((b) => b.name === name);
    if (existing) return existing;
    if (insert?.name === name) return insert;
    if (added.length === 1 && renaming?.index === i) {
      if (renaming.value !== undefined)
        Object.defineProperty(values, name, {
          value: renaming.value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      return { ...renaming.blank, name };
    }
    return Blank.parse({ name, type: "text" });
  });
  if (added.length || !prompts.some((p) => p.includes("{}")) || removed.length > 1)
    renaming = undefined;
  return {
    ...draft,
    manifest: { ...draft.manifest, prompts, blanks },
    values,
    renaming,
    dirty: true,
  };
}

export function previewPrompts(manifest: ToolManifest, values: BlankValues) {
  try {
    return { ...fillPrompts(manifest, values), error: undefined };
  } catch (error) {
    if (error instanceof ServiceError && error.code === "tool_prompt_too_large")
      return { text: "", missing: [], error: t.longValues };
    throw error;
  }
}

export function draftError({ manifest: m }: Draft) {
  if (!m.prompts.some((p) => p.trim())) return t.noPrompt;
  if (m.prompts.some((p) => p.length > 20000)) return t.tooLong;
  if (m.blanks.length > 40) return t.tooMany;
  if (
    m.blanks.some(
      (b) =>
        b.type === "pick" &&
        (!b.options.length ||
          b.options.length > 50 ||
          b.options.some((o) => !o.trim()) ||
          new Set(b.options.map((o) => o.trim())).size !== b.options.length),
    )
  )
    return t.optionsError;
  return previewPrompts(m, {}).error;
}

export function saveInput(draft: Draft) {
  const blanks = draft.manifest.blanks.map((b) => {
    const options = b.type === "pick" ? b.options.map((o) => o.trim()) : [];
    const value =
      b.type === "file" || (b.type === "pick" && !options.includes(b.value.trim()))
        ? ""
        : b.type === "pick"
          ? b.value.trim()
          : b.value;
    return { ...b, value, options, sentence: b.type === "switch" ? b.sentence : "" };
  });
  return {
    toolId: draft.toolId,
    manifest: { ...draft.manifest, blanks },
    addFiles: draft.additions.map(({ path, source }) => ({ path, source })),
    removeFiles: draft.removals,
  };
}

export function reading(blank: Blank, values: BlankValues) {
  return Object.hasOwn(values, blank.name) ? (values[blank.name] ?? "") : blank.value;
}
