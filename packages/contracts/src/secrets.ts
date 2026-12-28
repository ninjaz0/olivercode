import { z } from "zod";
import { done, id, type ServiceDef, time } from "./service.ts";

import { SecretReference } from "./vaults.ts";

const ticket = z.strictObject({ taskId: id, turnId: id, requestId: id });
// Present on the owning task only while the card is open. Never contains an answer.
export const SecretRequest = ticket.extend({
  service: id.max(100),
  purpose: id.max(240),
  field: id.max(80),
  expiresAt: time,
  automation: id.optional(),
});
export type SecretRequest = z.infer<typeof SecretRequest>;

// This channel has neither a command id nor a replay log. Errors use fixed codes only.
export const SecretsApi = {
  methods: {
    submit: { input: ticket.extend({ value: z.string().min(1).max(16384) }), output: done },
    submitReference: {
      input: ticket.extend({ reference: SecretReference, remember: z.boolean().optional() }),
      output: done,
    },
    decline: { input: ticket, output: done },
  },
  events: z.never(),
} satisfies ServiceDef;
