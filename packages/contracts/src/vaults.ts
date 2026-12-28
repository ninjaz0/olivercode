import { z } from "zod";
import { done, id, none, type ServiceDef } from "./service.ts";

const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
const sourceId = z.uuid();
const revision = z.int().nonnegative();
// Personal desktop integration only. No login tokens, CLI paths or shell options.
export const SourceConfig = z.strictObject({
  kind: z.literal("onepassword"),
  name,
  account: z
    .string()
    .trim()
    .max(255)
    .regex(/^(?:[a-z\d][a-z\d.-]*)?$/i),
});
export const SecretSource = SourceConfig.extend({ sourceId });
export type SecretSource = z.infer<typeof SecretSource>;

const locator = z.strictObject({
  sourceId,
  vaultId: id.regex(/^[a-z\d]{26}$/i),
  itemId: id.regex(/^[a-z\d]{26}$/i),
});
export const SecretReference = locator.extend({
  field: z
    .string()
    .trim()
    .regex(/^[\w. -]+(?:\/[\w. -]+)?$/),
});
export type SecretReference = z.infer<typeof SecretReference>;
export const VaultItem = locator.extend({
  title: id,
  vault: id,
  field: SecretReference.shape.field,
});
export type VaultItem = z.infer<typeof VaultItem>;

export const SavedSecret = z.strictObject({
  id: z.uuid(),
  name,
  vault: id,
  reference: SecretReference,
});
export type SavedSecret = z.infer<typeof SavedSecret>;
export const VaultSettings = z.strictObject({
  revision,
  sources: z.array(SecretSource),
  saved: z.array(SavedSecret),
});
export type VaultSettings = z.infer<typeof VaultSettings>;

// These methods expose names and status only. A read can only end at a live card.
export const VaultsApi = {
  methods: {
    list: { input: none, output: VaultSettings },
    add: { input: SourceConfig, output: SecretSource },
    rename: { input: z.strictObject({ sourceId, name }), output: done },
    remove: { input: z.strictObject({ sourceId, revision }), output: done },
    save: { input: SavedSecret.omit({ id: true }), output: done },
    forget: { input: SavedSecret.pick({ id: true }), output: done },
    probe: { input: z.strictObject({ sourceId }), output: done },
    items: { input: z.strictObject({ sourceId }), output: z.array(VaultItem) },
    check: { input: SecretReference, output: done },
  },
  events: z.strictObject({ type: z.literal("changed") }),
} satisfies ServiceDef;
