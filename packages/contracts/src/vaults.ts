import { z } from "zod";
import { serviceAddress } from "./balances.ts";
import { done, id, none, type ServiceDef } from "./service.ts";

const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
const sourceId = z.uuid();
const revision = z.int().nonnegative();
// Only metadata goes to disk and to the list API.
export const SourceConfig = z.strictObject({
  kind: z.enum(["onepassword", "connect"]),
  address: serviceAddress.optional(),
  unattended: z.boolean().optional(),
  name,
  account: z
    .string()
    .trim()
    .max(255)
    .regex(/^(?:[a-z\d][a-z\d.-]*)?$/i),
});
export const AddSource = SourceConfig.extend({
  token: id
    .max(16384)
    .regex(/^[^\r\n]+$/)
    .optional(),
}).refine((s) =>
  s.kind === "connect"
    ? !!s.address && !!s.token && !s.account
    : !s.address && !s.token && !s.unattended,
);
export const SecretSource = SourceConfig.extend({
  sourceId,
  storage: z.enum(["memory", "encrypted"]).optional(),
});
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
export const AutomationScope = z.strictObject({
  kind: z.enum(["schedule", "flow"]),
  id,
  version: id,
  title: id,
  projectDir: id,
  agentId: id,
  service: id,
  purpose: id,
  field: id,
});
export type AutomationScope = z.infer<typeof AutomationScope>;
const grant = z.strictObject({
  grantId: z.uuid(),
  scope: AutomationScope,
  reference: SecretReference,
});
export const VaultSettings = z.strictObject({
  revision,
  sources: z.array(SecretSource),
  saved: z.array(SavedSecret),
  grants: z.array(grant).optional(),
});
export type VaultSettings = z.infer<typeof VaultSettings>;

// These methods expose names and status only. A read can only end at a live card.
export const VaultsApi = {
  methods: {
    list: { input: none, output: VaultSettings },
    revoke: { input: grant.pick({ grantId: true }), output: done },
    add: { input: AddSource, output: SecretSource },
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
