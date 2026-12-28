import { z } from "zod";
import { id, time } from "./service.ts";

const checksum = z.string().regex(/^[a-f0-9]{64}$/);
export const MoveFile = z.strictObject({
  path: id,
  size: time,
  hash: checksum,
  executable: z.boolean(),
});
export const Manifest = z.strictObject({
  version: z.literal(1),
  source: id,
  turnId: id,
  agentId: id,
  title: id,
  summary: z.string(),
  git: z.boolean(),
  files: z.array(MoveFile),
});
export type Manifest = z.infer<typeof Manifest>;
export const Transfer = z.strictObject({
  hostId: z.uuid(),
  deviceId: z.uuid(),
  name: id,
  moveId: checksum,
  targetId: z.uuid().optional(),
});
export type Transfer = z.infer<typeof Transfer>;
export const MovePlan = z.object({
  planId: z.uuid(),
  agentId: id,
  title: id,
  summary: z.string(),
  files: z.array(MoveFile),
  git: z.boolean(),
  skipped: z.array(z.string()),
  agents: z.array(z.object({ agentId: id, name: id })),
});
export type MovePlan = z.infer<typeof MovePlan>;
const move = { moveId: checksum };
export const TransferAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("agents") }),
  z.strictObject({ action: z.literal("begin"), ...move, bytes: time, header: time }),
  z.strictObject({
    action: z.literal("chunk"),
    ...move,
    offset: time,
    data: z.base64().min(1).max(524288),
  }),
  z.strictObject({ action: z.literal("prepare"), ...move }),
  z.strictObject({ action: z.literal("commit"), ...move }),
  z.strictObject({ action: z.literal("cancel"), ...move }),
]);
export type TransferAction = z.infer<typeof TransferAction>;
export const TransferReply = z.object({
  type: z.literal("transfer"),
  offset: time,
  taskId: z.uuid().optional(),
  agents: MovePlan.shape.agents.optional(),
  cancelled: z.boolean().optional(),
});
export type TransferReply = z.infer<typeof TransferReply>;
export const MoveProgress = z.strictObject({
  type: z.literal("moving"),
  taskId: id,
  sent: time,
  total: time,
  stage: z.enum(["backup", "sending", "prepare", "commit"]),
});
export type MoveProgress = z.infer<typeof MoveProgress>;
