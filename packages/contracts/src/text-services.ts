import { z } from "zod";
import { done, none, type ServiceDef } from "./service.ts";

export const TitleInstructions = z.strictObject({
  global: z.string().max(2000).default(""),
  projects: z.record(z.string().min(1), z.string().max(2000)).default({}),
});
export type TitleInstructions = z.infer<typeof TitleInstructions>;

export const TextProtocol = z.enum(["openai", "claude", "openrouter", "compatible"]);
export type TextProtocol = z.infer<typeof TextProtocol>;
export const textAddresses: Record<TextProtocol, string> = {
  openai: "https://api.openai.com/v1",
  claude: "https://api.anthropic.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  compatible: "http://127.0.0.1:11434/v1",
};
export const textAgentId = (serviceId: string) => `text-${serviceId}`;
export const TextIssue = z.enum([
  "text_limit",
  "text_disabled",
  "text_auth",
  "text_storage",
  "text_quota",
  "text_network",
  "text_model",
  "text_timeout",
  "text_response",
  "text_project",
  "text_private",
  "text_changed",
  "text_busy",
]);
const model = z.string().trim().min(1).max(256);
export const TextServiceModel = z.strictObject({
  mode: z.literal("service"),
  serviceId: z.uuid(),
  modelId: model,
});
const identity = z.strictObject({ serviceId: z.uuid(), revision: z.uuid() });
const target = z.strictObject({
  protocol: TextProtocol,
  address: z.string().trim().max(2048),
});
const config = target.extend({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  modelId: model,
});
export const TextService = config.extend({
  ...identity.shape,
  storage: z.enum(["none", "encrypted", "memory", "missing"]),
});
export type TextService = z.infer<typeof TextService>;
// These two requests use the private transport. An absent key keeps the credential
// only for the exact same endpoint. An empty key explicitly removes it.
const privateFields = {
  previous: identity.optional(),
  key: z.string().trim().max(8192).optional(),
};
export const TextApi = {
  methods: {
    list: { input: none, output: z.array(TextService) },
    save: { input: config.extend(privateFields), output: TextService },
    remove: { input: identity, output: done },
    models: {
      input: target.extend(privateFields),
      output: z.array(model).max(5000),
    },
  },
  events: z.strictObject({ type: z.literal("changed") }),
} satisfies ServiceDef;

export type TextGenerator = (
  choice: z.infer<typeof TextServiceModel>,
  prompt: string,
  signal: AbortSignal,
  claim: () => boolean,
  outputCharacters?: number,
) => Promise<{ text: string; tokens?: number; costUsd?: number } | undefined>;
