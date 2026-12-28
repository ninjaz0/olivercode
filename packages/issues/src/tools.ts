import {
  type EnginePort,
  type Handlers,
  type IssueChange,
  type IssuePlan,
  type IssueScope,
  type IssuesApi,
  type IssueTool,
  IssueToolInputs,
} from "@olivercode/contracts";
import { fail, same } from "./driver.ts";
import { destination, digest } from "./plans.ts";
import { external } from "./tasks.ts";

type Permission = "read" | "write" | "link";
export interface IssueToolContext {
  taskId: string;
  signal?: AbortSignal;
  // Trusted callbacks supplied per invocation by the host, never by tool arguments.
  allowed: (permission: Permission) => Promise<boolean>;
  review: (plan: IssuePlan) => Promise<boolean>;
}
// The local MCP bridge refuses replies at 28,000 UTF-8 bytes. Bind each
// continuation to the complete re-read so that changing pages never get spliced.
async function excerpt(data: unknown, cursor?: { offset: number; version: string }) {
  const raw = JSON.stringify(data);
  if (!cursor && Buffer.byteLength(raw) < 26000) return { source: external, data };
  const version = await digest(data);
  if (cursor && (cursor.version !== version || cursor.offset >= raw.length)) fail("stale_plan");
  const start = cursor?.offset ?? 0;
  let end = Math.min(start + 7500, raw.length);
  if (end < raw.length && raw.charCodeAt(end - 1) >= 0xd800 && raw.charCodeAt(end - 1) <= 0xdbff)
    end--;
  return {
    source: external,
    fragment: raw.slice(start, end),
    next: end < raw.length ? { offset: end, version } : undefined,
  };
}

export function issueTools(api: Handlers<typeof IssuesApi>, engine: EnginePort) {
  async function invoke(tool: IssueTool, input: unknown, context: IssueToolContext) {
    const { taskId } = context;
    async function access(permission: Permission, scope?: IssueScope) {
      if (context.signal?.aborted) fail("cancelled");
      if ((await context.allowed(permission)) !== true) fail("forbidden");
      const list = await engine.request({ type: "tasks" });
      const task = list.type === "tasks" && list.tasks.find((t) => t.taskId === taskId);
      if (!task || task.sideOf || task.box === "archived") fail("forbidden");
      const { projectDir } = task;
      const project = await engine.request({ type: "project", projectDir });
      if (
        project.type !== "project" ||
        !project.trusted ||
        project.missing ||
        project.projectDir !== projectDir
      )
        fail("forbidden");
      const bindings = (await api.status({})).bindings.filter((b) => b.projectDir === projectDir);
      const contains = (s: IssueScope) =>
        bindings.some((b) => same(b, s) && b.scopes.includes(s.scope));
      if (scope && !contains(scope)) fail("wrong_scope");
      if (context.signal?.aborted) fail("cancelled");
      return { projectDir, contains };
    }
    function parse<K extends IssueTool>(name: K) {
      const result = IssueToolInputs[name].safeParse(input);
      if (!result.success) fail("invalid_input");
      return result.data as ReturnType<(typeof IssueToolInputs)[K]["parse"]>;
    }
    async function propose(change: IssueChange) {
      const target = destination(change);
      const { projectDir } = await access("write", target);
      const plan = await api.plan({ projectDir, change });
      const { planId, version } = plan;
      if (context.signal?.aborted || (await context.review(plan)) !== true) fail("cancelled");
      if ((await access("write", target)).projectDir !== projectDir) fail("forbidden");
      const result = await api.execute({ planId, version });
      return { status: result.status, ref: result.ref, missing: result.missing };
    }
    switch (tool) {
      case "list_issues": {
        const { filter, cursor } = parse(tool);
        const { projectDir } = await access("read", filter?.scope);
        return excerpt(await api.list({ filter: { ...filter, projectDir } }), cursor);
      }
      case "read_issue": {
        const { ref, cursor } = parse(tool);
        await access("read", ref);
        return excerpt(await api.detail({ ref }), cursor);
      }
      case "create_issue":
        return propose({ kind: "create", ...parse(tool) });
      case "comment_on_issue":
        return propose({ kind: "comment", ...parse(tool) });
      case "set_issue_state":
        return propose({ kind: "transition", ...parse(tool) });
      case "link_issue":
      case "unlink_issue": {
        const { ref } = parse(tool);
        await access("link", ref);
        return tool === "link_issue" ? api.link({ taskId, ref }) : api.unlink({ taskId, ref });
      }
      case "list_thread_issues": {
        const { cursor } = parse(tool);
        const { contains } = await access("read");
        return excerpt(
          (await api.links({ taskId })).filter((l) => contains(l.ref)),
          cursor,
        );
      }
      default:
        return fail("unsupported");
    }
  }
  return { inputs: IssueToolInputs, invoke };
}
