import {
  type IssueCapabilities,
  type IssueCatalog,
  type IssueChange,
  type IssueDetail,
  type IssueOption,
  type IssuePlan,
  type IssueRef,
  type IssueResult,
  IssueScope,
  issueId,
  ServiceError,
} from "@olivercode/contracts";
import { z } from "zod";
import { fail, type IssueDriver, scopeOf, type WriteReceipt } from "./driver.ts";

export async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const Pending = z.strictObject({
  planId: z.uuid(),
  scope: IssueScope,
  key: z.string().optional(),
  kind: z.string(),
  fingerprint: z.string(),
  expected: z.record(z.string(), z.string()),
  previous: z.array(z.string()),
  commentId: z.string().optional(),
});
export type Pending = z.infer<typeof Pending>;
const ids = (options: IssueOption[]) => options.map((x) => x.id).sort();
const labels = (options: IssueOption[]) => options.map((x) => x.name).join("、");
const select = (options: IssueOption[], id: string) =>
  options.find((x) => x.id === id) ?? fail("invalid_choice");
const commentDigest = (body: string, audience?: string) =>
  digest([body.replace(/\r\n/g, "\n"), audience]);
export function destination(change: IssueChange) {
  return change.kind === "create" ? change.scope : scopeOf(change.ref);
}
export async function review(
  driver: IssueDriver,
  caps: IssueCapabilities,
  raw: IssueChange,
  current?: IssueDetail,
) {
  const change = structuredClone(raw);
  const scope = destination(change);
  const fields: IssuePlan["fields"] = [];
  const warnings: IssuePlan["warnings"] = [];
  const expected: Record<string, string> = {};
  let catalog: IssueCatalog | undefined;
  if (
    scope.tracker === "github" &&
    (("body" in change && (change.body?.length ?? 0) > 60000) ||
      ("labels" in change &&
        ((change.labels?.length ?? 0) > 100 || change.labels?.some((v) => v.length > 100))) ||
      ("assignees" in change && (change.assignees?.length ?? 0) > 10))
  )
    fail("invalid_input");
  if (change.kind !== "create" && (!current || current.version !== change.version))
    fail("stale_plan");
  if (change.kind !== "react" && !caps[change.kind]) fail("read_only");
  function format(text: string) {
    const formatted = driver.format?.(text);
    if (formatted?.warning) warnings.push("format");
    return (formatted?.body ?? text).replace(/\r\n/g, "\n");
  }
  if (change.kind === "comment" && current) {
    if (current.kind === "unknown") fail("unknown_type");
    if (current.kind === "service") {
      change.audience ??= "internal";
      if (change.audience !== "internal" && change.audience !== "customer")
        fail("invalid_audience");
    } else {
      change.audience ??= "normal";
      if (change.audience !== "normal") fail("invalid_audience");
    }
    const body = current.kind === "service" ? change.body : format(change.body);
    fields.push({ field: "comment", after: change.body });
    expected.comment = await commentDigest(body, change.audience);
  } else if (change.kind === "transition" && current) {
    const action = current.actions.find((a) => a.id === change.actionId) ?? fail("invalid_choice");
    fields.push({ field: "state", before: current.state.name, after: action.name });
    expected.state = await digest(action.to);
  } else if (change.kind === "react" && current) {
    if (!caps.reactions.includes(change.reaction) || current.reacted.includes(change.reaction))
      fail("invalid_choice");
    fields.push({ field: "reaction", after: change.reaction });
    expected.reaction = await digest(change.reaction);
  } else if (change.kind === "create" || change.kind === "edit") {
    if (change.kind === "create" || change.assignees || change.labels)
      catalog = await driver.catalog(scope);
    if (change.kind === "create") {
      if (scope.tracker === "jira") {
        const type = select(catalog?.types ?? [], change.typeId ?? "");
        fields.push({ field: "type", after: type.name });
        expected.type = await digest(type.name);
      } else if (change.typeId) fail("invalid_choice");
    }
    if (change.title !== undefined) {
      fields.push({ field: "title", before: current?.title, after: change.title });
      expected.title = await digest(change.title);
    }
    if (change.body !== undefined) {
      if (current?.warnings.includes("format")) warnings.push("format");
      fields.push({ field: "body", before: current?.body, after: change.body });
      expected.body = await digest(format(change.body));
    }
    for (const field of ["labels", "assignees"] as const) {
      const values = change[field];
      if (!values) continue;
      if (!caps[field] || !catalog || new Set(values).size !== values.length)
        fail("invalid_choice");
      if (field === "assignees" && scope.tracker !== "github" && values.length > 1)
        fail("invalid_choice");
      const existing = current?.[field] ?? [];
      const choices = [...catalog[field], ...existing];
      const items = values.map((value) => select(choices, value));
      fields.push({ field, before: labels(existing), after: labels(items) });
      expected[field] = await digest(ids(items));
    }
    if (change.kind === "edit" && change.priority) {
      if (!caps.priority || !current) fail("invalid_choice");
      const priority = select(current.priorities, change.priority);
      fields.push({ field: "priority", before: current.priority?.name, after: priority.name });
      expected.priority = await digest(priority.id);
    }
  }
  if (!fields.length) fail("invalid_choice");
  const version = await digest([current?.version, scope, fields, expected, warnings]);
  return { change, fields, warnings: [...new Set(warnings)], expected, version };
}
export async function prepare(
  plan: IssuePlan,
  expected: Record<string, string>,
  driver: IssueDriver,
  current?: IssueDetail,
): Promise<Pending> {
  const { change: c, planId } = plan;
  const scope = destination(c);
  const previous =
    c.kind === "create"
      ? (await driver.list(scope)).issues.map((x) => x.ref.key)
      : c.kind === "comment"
        ? (current?.comments.map((x) => x.id) ?? [])
        : [];
  const key = c.kind === "create" ? undefined : c.ref.key;
  const fingerprint = await digest([issueId(scope), key, c.kind, expected]);
  return { planId, scope, key, kind: c.kind, previous, expected, fingerprint };
}
export async function checkWrite(
  pending: Pending,
  driver: IssueDriver,
  read: (ref: IssueRef) => Promise<IssueDetail>,
  rejected = false,
): Promise<IssueResult> {
  const { planId, scope, expected, previous, commentId, kind } = pending;
  let key = pending.key;
  const result = (status: IssueResult["status"], missing: string[] = []): IssueResult => ({
    planId,
    status,
    missing,
    ref: key ? { ...scope, key } : undefined,
  });
  try {
    if (!key) {
      // A lost create response has no trustworthy ID. Look for a unique new candidate,
      // but never claim another user's simultaneous creation as our own.
      const candidates = (await driver.list(scope)).issues.filter(
        (i) => !previous.includes(i.ref.key),
      );
      const matches: IssueRef[] = [];
      for (const i of candidates)
        if ((await digest(i.title)) === expected.title) matches.push(i.ref);
      if (matches.length === 1) key = matches[0]?.key;
      if (key) await read({ ...scope, key });
      return result(rejected ? "rejected" : "unknown");
    }
    const current = await read({ ...scope, key });
    const missing: string[] = [];
    for (const [field, value] of Object.entries(expected)) {
      let ok = false;
      if (field === "comment") {
        for (const c of current.comments) {
          if (previous.includes(c.id) || (commentId && c.id !== commentId)) continue;
          // A matching body by someone else is not a receipt. Without a returned
          // comment ID, require the provider's immutable author ID as well.
          if (!commentId && c.authorId !== scope.account) continue;
          if ((await commentDigest(c.body, c.audience)) === value) ok = true;
        }
      } else if (field === "reaction") {
        for (const r of current.reacted) if ((await digest(r)) === value) ok = true;
      } else {
        const actual = {
          title: current.title,
          body: current.body.replace(/\r\n/g, "\n"),
          type: current.typeName,
          labels: ids(current.labels),
          assignees: ids(current.assignees),
          state: current.state.id,
          priority: current.priority?.id,
        };
        ok = (await digest(actual[field as keyof typeof actual] ?? null)) === value;
      }
      if (!ok) missing.push(field);
    }
    if (rejected) return result("rejected", missing);
    if (!missing.length) return result("verified");
    if (
      (kind === "comment" && current.warnings.includes("incomplete")) ||
      (!commentId && kind === "comment")
    )
      return result("unknown", missing);
    return result("partial", missing);
  } catch {
    return result(rejected ? "rejected" : "unknown");
  }
}
export async function submit(
  driver: IssueDriver,
  change: IssueChange,
): Promise<WriteReceipt & { rejected?: boolean; lost?: boolean }> {
  try {
    return await driver.write(change);
  } catch (error) {
    if (
      error instanceof ServiceError &&
      [
        "login_required",
        "not_found",
        "forbidden",
        "rejected",
        "rate_limited",
        "account_mismatch",
        "invalid_request",
        "sensitive",
        "gh_missing",
        "outdated",
        "busy",
      ].includes(error.code)
    )
      return { rejected: true };
    return { lost: true };
  }
}
