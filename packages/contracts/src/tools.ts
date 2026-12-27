// The toolbox. A tool is a folder: 工具.json plus the files it carries.
import { z } from "zod";
import { done, id, none, type ServiceDef, ServiceError, text, time } from "./service.ts";
import { PermissionMode } from "./settings.ts";

export const BlankType = z.enum(["text", "long", "pick", "file", "date", "switch"]);
export type BlankType = z.infer<typeof BlankType>;
// `name` is what stands between { and } in a prompt.
export const Blank = z.strictObject({
  name: z.string().regex(/^[^{}\r\n]{1,20}$/),
  type: BlankType,
  value: z.string().default(""),
  options: z.array(text).max(50).default([]),
  // For a switch: the sentence put in the prompt when it is on.
  sentence: z.string().default(""),
});
export type Blank = z.infer<typeof Blank>;
export const ToolCategory = z.enum(["office", "web", "image", "writing", "code"]);
export type ToolCategory = z.infer<typeof ToolCategory>;
export const ToolManifest = z.strictObject({
  version: z.literal(1),
  name: z.string().trim().min(1).max(40),
  description: z.string().max(200).default(""),
  category: ToolCategory,
  icon: z.string().max(40).default(""),
  author: z.string().max(60).default(""),
  prompts: z.array(z.string().max(20000)).min(1).max(20),
  blanks: z.array(Blank).max(40).default([]),
  // Commands the tool says it will run. Shown before importing, never run by OliverCode itself.
  commands: z.array(z.string().max(2000)).max(50).default([]),
  defaults: z
    .strictObject({
      agentId: id.optional(),
      permission: PermissionMode.optional(),
      after: z.enum(["result", "folder", "preview"]).default("result"),
    })
    .prefault({}),
});
export type ToolManifest = z.infer<typeof ToolManifest>;
// ZIP entries must be portable as-is. Only suggested folder/file names may be changed.
export function toolFolderName(name: string): string {
  const safe = name
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, "_")
    .trim()
    .replace(/[. ]+$/u, "");
  if (!safe) return "工具";
  if (/^(?:\.git(?:ignore)?|git~1)$/i.test(safe.replace(/\u200c|\u200d|\ufeff/g, "")))
    return `_${safe}`;
  const base = safe.split(".")[0]?.trimEnd() ?? "";
  return /^(con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³])$/i.test(base)
    ? `_${safe}`
    : safe;
}
export const ToolFile = z.object({ path: id, size: time, runnable: z.boolean() });
export type ToolFile = z.infer<typeof ToolFile>;
export const Tool = z.object({
  toolId: id,
  source: z.enum(["builtin", "mine", "imported"]),
  manifest: ToolManifest,
  files: z.array(ToolFile),
  pinned: z.boolean(),
  uses: time,
  updatedAt: time,
});
export type Tool = z.infer<typeof Tool>;
export const BlankValues = z.record(z.string(), z.union([z.string(), z.boolean()]));
export type BlankValues = z.infer<typeof BlankValues>;
const one = z.strictObject({ toolId: id });
export const ToolsApi = {
  methods: {
    list: { input: none, output: z.object({ tools: z.array(Tool) }) },
    // Built-in tools are read-only. Saving one makes the user's own copy.
    save: {
      input: z.strictObject({
        toolId: id.optional(),
        manifest: ToolManifest,
        addFiles: z.array(z.strictObject({ source: id, path: id })).default([]),
        removeFiles: z.array(id).default([]),
      }),
      output: Tool,
    },
    copy: { input: one, output: Tool },
    remove: { input: one, output: z.object({ undoId: id }) },
    restore: { input: z.strictObject({ undoId: id }), output: Tool },
    pin: { input: z.strictObject({ toolId: id, pinned: z.boolean() }), output: Tool },
    readFile: {
      input: z.strictObject({ toolId: id, path: id }),
      output: z.object({ text: z.string().optional(), size: time, truncated: z.boolean() }),
    },
    // Reads a .octool file or a folder without installing it.
    inspect: {
      input: z.strictObject({ source: id }),
      output: z.object({
        importId: id,
        manifest: ToolManifest,
        files: z.array(ToolFile),
        // Declared commands plus scripts found in the files.
        commands: z.array(z.string()),
      }),
    },
    import: { input: z.strictObject({ importId: id }), output: Tool },
    cancelImport: { input: z.strictObject({ importId: id }), output: done },
    export: { input: z.strictObject({ toolId: id, target: id }), output: done },
    // The text to send. `seedId` goes into the engine's `create` when the tool carries files.
    prepare: {
      input: z.strictObject({ toolId: id, values: BlankValues }),
      output: z.object({ text: z.string(), missing: z.array(z.string()), seedId: id.optional() }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("tool"), tool: Tool }),
    z.object({ type: z.literal("removed"), toolId: id }),
  ]),
} satisfies ServiceDef;
// Shared by the store and the live preview, so both always show the same text.
export function blankNames(prompts: readonly string[]) {
  return [
    ...new Set(
      prompts.flatMap((p) => [...p.matchAll(/\{([^{}\r\n]{1,20})\}/g)].map((m) => m[1] as string)),
    ),
  ];
}
export function fillPrompts(
  manifest: Pick<ToolManifest, "prompts" | "blanks">,
  values: BlankValues,
) {
  const missing = new Set<string>();
  // A very small package can repeat a large default thousands of times.
  const replacements = new Map<string, string>();
  let remaining = 1024 * 1024;
  function replacement(name: string) {
    const blank = manifest.blanks.find((b) => b.name === name);
    const value = (Object.hasOwn(values, name) ? values[name] : undefined) ?? blank?.value ?? "";
    if (blank?.type === "switch")
      return value === true || value === "true" ? blank.sentence || name : "";
    if (typeof value === "string" && value.trim()) return value.trim();
    missing.add(name);
    return `【${name}】`;
  }
  const fill = (prompt: string) =>
    prompt.replace(/\{([^{}\r\n]{1,20})\}/g, (_, name: string) => {
      const part = replacements.get(name) ?? replacement(name);
      replacements.set(name, part);
      remaining -= part.length;
      if (remaining < 0) throw new ServiceError("tool_prompt_too_large");
      return part;
    });
  const parts = manifest.prompts.map((p) => fill(p).trim()).filter(Boolean);
  const text =
    parts.length > 1 ? parts.map((p, i) => `第 ${i + 1} 步：${p}`).join("\n\n") : (parts[0] ?? "");
  return { text, missing: [...missing] };
}
