import { Citation, ForgeRepo, IssueRef } from "@olivercode/contracts";
import { z } from "zod";

const id = z.string().min(1).max(512);
export const windowChannel = "oc:task-window";
export const target = z.discriminatedUnion("page", [
  z.object({
    page: z.literal("task"),
    taskId: id,
    panel: z
      .enum(["changes", "files", "terminal", "web", "side", "helpers", "pr", "issues", "devices"])
      .optional(),
    path: z.string().max(32767).optional(),
    entryId: id.optional(),
    citation: Citation.optional(),
    find: z.boolean().optional(),
    search: z.string().max(4096).optional(),
    open: z.enum(["context", "swap", "rewind", "undo", "putBack", "taskTools"]).optional(),
    filePosition: z
      .object({ line: z.int().nonnegative(), column: z.int().nonnegative() })
      .optional(),
  }),
  z.object({
    page: z.literal("pr"),
    repo: ForgeRepo.optional(),
    number: z.int().positive().optional(),
    taskId: id.optional(),
    tab: z.enum(["summary", "files", "checks", "commits", "timeline", "guide"]).optional(),
    merge: z.boolean().optional(),
  }),
  z.object({
    page: z.literal("issues"),
    ref: IssueRef.optional(),
    focus: z.enum(["state", "comment"]).optional(),
  }),
  z.object({
    page: z.enum(["settings", "tools", "new", "board", "usage", "auto"]),
    section: id.optional(),
    editId: id.optional(),
    toolId: id.optional(),
  }),
]);
export type Target = z.infer<typeof target>;
export const request = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("state") }),
  z.strictObject({ type: z.literal("detach"), taskId: id, route: target.optional() }),
  z.strictObject({ type: z.literal("focus"), route: target }),
  z.strictObject({ type: z.literal("return"), taskId: id, route: target.optional() }),
  z.strictObject({ type: z.literal("saved"), token: z.uuid(), ok: z.boolean() }),
  z.strictObject({ type: z.literal("ready") }),
]);
export const state = z.strictObject({
  owner: id.optional(),
  ids: z.array(id).max(3),
  route: target.optional(),
  status: z.enum(["ok", "limit", "cancel", "failed"]).default("ok"),
});
export type State = z.infer<typeof state>;
export const change = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("owners"), ids: z.array(id).max(3) }),
  z.strictObject({ type: z.literal("go"), route: target }),
  z.strictObject({ type: z.literal("save"), token: z.uuid() }),
]);
export interface TaskWindows {
  request(input: z.input<typeof request>): Promise<State>;
  subscribe(listener: (e: z.infer<typeof change>) => void): () => void;
}
