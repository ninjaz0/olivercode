import { z } from "zod";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";

const client = id
  .trim()
  .min(1)
  .max(90)
  .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
const permission = z.enum(["read", "operate"]);
const taskId = id;
const requestId = id.max(160);
const after = time.optional();
const message = { requestId, text };
export const OutsideAction = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("list_tasks"), after }),
  z.strictObject({ name: z.literal("read_task"), taskId, after, cursor: id.optional() }),
  z.strictObject({ name: z.literal("wait_task"), taskId, turnId: id.optional() }),
  z.strictObject({ name: z.literal("get_result"), requestId }),
  // projectDir can be left out when only one project was allowed.
  z.strictObject({ name: z.literal("start_task"), projectDir: id.optional(), ...message }),
  z.strictObject({ name: z.literal("send_message"), taskId, ...message }),
  z.strictObject({ name: z.literal("stop_task"), taskId, requestId }),
]);
export type OutsideAction = z.infer<typeof OutsideAction>;
const key = z.string().regex(/^[a-f0-9]{64}$/);
const identity = { key, client };
const grant = z.strictObject({
  id: z.uuid(),
  name: client,
  client: client.optional(),
  expiresAt: time,
  projectDir: id.optional(),
  // Every project the user trusts, now or later, instead of the single one above.
  all: z.boolean().optional(),
  permission: permission.optional(),
  activity: z.array(z.strictObject({ at: time, name: id, taskId: id.optional() })),
});
export type OutsideApp = z.infer<typeof grant>;
export const OutsideApi = {
  methods: {
    status: {
      input: none,
      output: z.strictObject({ grants: z.array(grant), disabled: z.boolean() }),
    },
    invite: {
      input: z.strictObject({ name: client }),
      output: z.strictObject({ id: z.uuid(), config: id }),
    },
    decide: {
      input: z.strictObject({
        id: z.uuid(),
        // Left out for all trusted projects.
        projectDir: id.optional(),
        permission,
        days: z.int().min(1).max(30),
      }),
      output: done,
    },
    revoke: { input: z.strictObject({ id: z.uuid() }), output: done },
    // The stdio process can only reach these two methods.
    access: {
      input: z.strictObject(identity),
      output: z.strictObject({ permission: permission.optional() }),
    },
    perform: {
      input: z.strictObject({ ...identity, action: OutsideAction }),
      output: z.record(z.string(), z.json()),
    },
  },
  events: z.strictObject({ type: z.literal("outside_changed") }),
} satisfies ServiceDef;
