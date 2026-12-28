import { z } from "zod";

export const PermissionMode = z.enum(["ask", "edit", "auto", "all"]);
export type PermissionMode = z.infer<typeof PermissionMode>;
