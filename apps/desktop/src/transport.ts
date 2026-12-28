import { AppSettings, PowerState, SetupApi, Task } from "@olivercode/contracts";
import { z } from "zod";
import { VaultCall, VaultResult } from "./vault.ts";
import { Call, Push, Reply } from "./wire.ts";

const id = z.int().positive();
// Issued by the host after native selection, file drop or consent. The public Call has no corresponding fields.
const Grants = z.strictObject({
  folder: z.string().optional(),
  condition: z.strictObject({ projectDir: z.string(), command: z.string() }).optional(),
  login: SetupApi.methods.loginImpact.output.optional(),
  argumentsConfirmed: z.literal(true).optional(),
  files: z.array(z.string()).optional(),
});
export type Grants = z.infer<typeof Grants>;
export const HostMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("power"), power: PowerState }),
  z.strictObject({
    type: z.literal("call"),
    id,
    call: Call.extend({ service: Call.shape.service.exclude(["secrets"]) }),
    grants: Grants,
  }),
  z.strictObject({
    type: z.literal("secret"),
    id,
    call: Call.extend({ service: z.literal("secrets") }),
  }),
  VaultResult,
  z.strictObject({ type: z.literal("close") }),
]);
export const WorkerMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("ready"),
    settings: AppSettings,
    tasks: z.array(Task),
    seq: z.int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("reply"), id, reply: Reply }),
  z.strictObject({ type: z.literal("push"), push: Push }),
  VaultCall,
  z.strictObject({ type: z.literal("closed") }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessage>;
