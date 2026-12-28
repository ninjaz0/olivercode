import { z } from "zod";
import { id, none, type ServiceDef, time } from "./service.ts";

export const UsageSettings = z.object({
  // Zero keeps all local turns. Visibility preferences don't delete history.
  keepDays: z.union([z.literal(0), z.literal(30), z.literal(90), z.literal(365)]).default(0),
  excludedAgents: z.array(id).default([]),
});
export type UsageSettings = z.infer<typeof UsageSettings>;
export const UsageModel = z.strictObject({ agentId: id, modelId: id.optional() });
export type UsageModel = z.infer<typeof UsageModel>;
export const UsageFilter = z.strictObject({
  // Omitted selects every model. IDs are scoped to the AI, before display names are applied.
  models: z.array(UsageModel).optional(),
  excludedAgents: z.array(id).optional(),
});
export type UsageFilter = z.infer<typeof UsageFilter>;
export const HistoryPreview = z.strictObject({
  source: z.enum(["codex", "claude"]),
  enabled: z.literal(false),
  folders: z.array(id),
  fields: z.array(z.enum(["time", "model", "input", "read", "write", "output"])),
});
export type HistoryPreview = z.infer<typeof HistoryPreview>;
// No paths supplied by the renderer and no operation for granting access or scanning files.
export const UsageApi = {
  methods: {
    catalog: {
      input: none,
      output: z.object({ models: z.array(UsageModel), since: time.optional() }),
    },
    preview: { input: none, output: z.array(HistoryPreview) },
  },
  events: z.object({ type: z.literal("pruned") }),
} satisfies ServiceDef;
