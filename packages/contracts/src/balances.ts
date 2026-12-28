import { z } from "zod";
import { credential } from "./forge.ts";
import { id, nearbyHost, none, type ServiceDef, time } from "./service.ts";

const label = id
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u)
  .refine((s) => !credential.test(s));
export const serviceAddress = id
  .trim()
  .max(2048)
  .refine((raw) => {
    const url = URL.parse(raw);
    return (
      !!url &&
      !url.username &&
      !url.password &&
      !/[?#\\]/.test(raw) &&
      !credential.test(raw) &&
      (url.protocol === "https:" || (url.protocol === "http:" && nearbyHost.test(url.hostname)))
    );
  });
export const BalanceKind = z.enum(["official", "http", "cliproxy", "newapi", "openrouter"]);
export type BalanceKind = z.infer<typeof BalanceKind>;
export const BalanceDraft = z.strictObject({
  kind: BalanceKind,
  name: label,
  enabled: z.boolean(),
  address: serviceAddress.optional(),
  agentId: id.optional(),
  userId: id.regex(/^\d+$/).optional(),
});
export type BalanceDraft = z.infer<typeof BalanceDraft>;
export const BalanceRecord = BalanceDraft.extend({
  sourceId: z.uuid(),
  secret: z.uuid().optional(),
  storage: z.enum(["memory", "encrypted"]).optional(),
});
export type BalanceRecord = z.infer<typeof BalanceRecord>;
export const BalanceFile = z.array(BalanceRecord);
const row = z.strictObject({
  sourceId: z.uuid(),
  name: label,
  account: id,
  window: label,
  at: time,
  remaining: z.number().optional(),
  percent: z.number().optional(),
  unit: label.optional(),
  reset: z.iso.datetime({ offset: true }).optional(),
  uncertain: z.boolean(),
});
export type BalanceRow = z.infer<typeof row>;
const status = z.strictObject({
  sources: z.array(
    BalanceRecord.omit({ secret: true }).extend({ error: id.optional(), busy: z.boolean() }),
  ),
  rows: z.array(row),
});
export type BalanceStatus = z.infer<typeof status>;
const key = z.strictObject({ sourceId: z.uuid() });
export const BalanceApi = {
  methods: {
    list: { input: none, output: status },
    save: {
      input: z.strictObject({
        sourceId: z.uuid().optional(),
        draft: BalanceDraft,
        value: id
          .max(8192)
          .regex(/^[^\r\n]+$/)
          .optional(),
      }),
      output: key,
    },
    enable: { input: key.extend({ enabled: z.boolean() }), output: none },
    remove: { input: key, output: none },
    refresh: { input: key, output: none },
  },
  events: z.strictObject({ type: z.literal("balances_changed") }),
} satisfies ServiceDef;
