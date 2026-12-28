import { z } from "zod";
import type { Server } from "./store.ts";

// A desktop policy, never a server annotation or an imported setting.
// Only the exact file lookup, scope and arguments can be remembered.
const repository = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const readFile = z.strictObject({
  owner: repository,
  repo: repository,
  path: z.string().min(1).max(512),
  ref: z.string().max(256).optional(),
  sha: z.string().max(64).optional(),
});
export function reviewedRead(s: Server, name: string, input: Record<string, unknown>) {
  const { target, fields } = s.draft;
  return (
    target.kind === "url" &&
    target.url === "https://api.githubcopilot.com/mcp/" &&
    name === "get_file_contents" &&
    fields.every((field) => !field.variable && field.name.toLowerCase() === "authorization") &&
    readFile.safeParse(input).success
  );
}
