import { type ForgeDetail, ForgePull, type ForgeSite } from "@olivercode/contracts";
import { obj } from "../github.ts";
import { fail, hash, masked } from "../safety.ts";

export type Row = Record<string, unknown>;
export type Repo = ForgeSite["repo"];
export type Client = (
  path: string,
  body?: unknown,
  method?: string,
  type?: string,
) => Promise<unknown>;
export type Checks = ForgePull["checks"];
export type Extra = Pick<ForgeDetail, "timeline" | "files" | "runs" | "incomplete">;
export interface Provider {
  base: string;
  cli?: string;
  headers(secret: string): Record<string, string>;
  user(c: Client): Promise<string>;
  access(
    c: Client,
  ): Promise<{ id: string; private: boolean; defaultBranch?: string; comment: boolean }>;
  list(c: Client, page: number): Promise<{ pulls: ForgePull[]; more: boolean }>;
  detail(
    c: Client,
    n: number,
  ): Promise<ForgePull & Extra & Pick<ForgeDetail, "body" | "mergeable" | "webUrl">>;
  comment?(c: Client, n: number, body: string): Promise<void>;
  refs?(
    c: Client,
    project: string,
    source: string,
    target: string,
  ): Promise<{ head: string; base: string; existing?: number }>;
  open?(
    c: Client,
    input: { source: string; target: string; title: string; body: string; draft: boolean },
  ): Promise<number>;
}
export { obj };
export const enc = encodeURIComponent;
export const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown): string =>
  typeof v === "string" ? masked(v) : typeof v === "number" ? String(v) : "";
export const required = (v: unknown) => str(v) || fail("invalid_response");
export const at = (v: unknown) => (typeof v === "number" ? v : Date.parse(str(v)) || 0);
export const actor = (v: unknown) =>
  str(
    obj(v).username ??
      obj(v).login ??
      obj(v).displayName ??
      obj(v).display_name ??
      obj(v).name ??
      v,
  ) || "—";
export const state = (v: unknown): ForgePull["state"] =>
  /merged|completed|fulfilled/i.test(str(v))
    ? "merged"
    : /closed|declined|abandoned|superseded/i.test(str(v))
      ? "closed"
      : "open";
export function check(value: unknown): Checks {
  const v = str(value).toLowerCase();
  if (["success", "successful", "passed", "succeeded"].includes(v)) return "passed";
  if (["failed", "failure", "error", "stopped", "canceled"].includes(v)) return "failed";
  if (
    ["pending", "created", "in_progress", "inprogress", "running", "waiting_for_resource"].includes(
      v,
    )
  )
    return "running";
  return v ? "unknown" : "none";
}
export function summary(x: Partial<ForgePull>) {
  return ForgePull.parse({
    requested: false,
    source: null,
    review: "unknown",
    checks: "unknown",
    labels: [],
    draft: false,
    ...x,
  });
}
export function file(
  path: unknown,
  oldPath: unknown,
  diff?: unknown,
  add?: unknown,
  del?: unknown,
): ForgeDetail["files"][number] {
  const patch = str(diff) || undefined;
  return {
    path: required(path),
    oldPath: oldPath !== path ? str(oldPath) || undefined : undefined,
    patch,
    additions: Number(add) || patch?.match(/^\+(?!\+\+)/gm)?.length || 0,
    deletions: Number(del) || patch?.match(/^-(?!--)/gm)?.length || 0,
    fingerprint: hash([path, oldPath, diff, add, del]),
    viewed: "unknown",
  };
}
export function note(id: unknown, user: unknown, body: unknown, time: unknown) {
  return {
    id: required(id),
    author: actor(user),
    body: str(body),
    at: at(time),
    kind: "commented",
  };
}
export const run = (i: number, name: unknown, status: unknown) => ({
  id: i + 1,
  attempt: 1,
  name: str(name) || "检查",
  state: check(status),
});
export function overall(runs: Extra["runs"]): Checks {
  return (
    (["failed", "approval", "running", "unknown", "passed"] as const).find((s) =>
      runs.some((r) => r.state === s),
    ) ?? "none"
  );
}
export async function extras(
  files: () => Promise<Extra["files"]>,
  comments: () => Promise<Extra["timeline"]>,
  checks: () => Promise<Extra["runs"]>,
): Promise<Extra> {
  const incomplete: Extra["incomplete"] = [];
  async function part<T>(key: Extra["incomplete"][number], fn: () => Promise<T[]>) {
    try {
      const items = await fn();
      if (items.length >= 100) incomplete.push(key);
      return items;
    } catch {
      incomplete.push(key);
      return [];
    }
  }
  const result = {
    files: await part("files", files),
    timeline: await part("timeline", comments),
    runs: await part("runs", checks),
    incomplete,
  };
  return result;
}
