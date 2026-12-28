import { randomUUID } from "node:crypto";
import {
  type ForgeAction,
  ForgePlan,
  type IssuePlan,
  type IssueTool,
  issueDefinitions,
} from "@olivercode/contracts";
import { type AppCall, refuse, sensitive, stale } from "./app.ts";
import { type ActionScope, fingerprint, untrusted } from "./app-policy.ts";
import type { AppServices } from "./app-services.ts";

function issuePreview(plan: IssuePlan) {
  const c = plan.change;
  const target = c.kind === "create" ? c.scope : c.ref;
  const action =
    c.kind === "create" ? "新建工单" : c.kind === "comment" ? "发表工单留言" : "修改工单进度";
  const where = [
    target.host,
    target.account,
    target.scope,
    "key" in target ? target.key : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title: action,
    external: true,
    detail: [
      where,
      ...plan.fields.map(
        (v) => `${v.field}\n${v.before !== undefined ? `${v.before} → ` : ""}${v.after}`,
      ),
      c.kind === "comment" && target.tracker === "jira"
        ? c.audience === "customer"
          ? "客户可见"
          : "内部备注"
        : undefined,
      ...plan.warnings,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
export async function issuesAction(
  api: NonNullable<AppServices["issues"]>,
  call: Extract<AppCall, { name: IssueTool }>,
  scope: ActionScope,
) {
  const { task, guard, signal, ask } = scope;
  const { name, args } = call;
  const link = name === "link_issue" || name === "unlink_issue";
  if (link) {
    const { ref } = call.args;
    await ask({
      title: name === "link_issue" ? "关联工单" : "解除工单关联",
      detail: `${task.title}\n${ref.host} · ${ref.account} · ${ref.scope} · ${ref.key}`,
      remember: fingerprint([ref.host, ref.account, ref.scope]),
    });
  }
  guard();
  const result = await api(name, args, {
    signal,
    taskId: task.taskId,
    allowed: async (permission) => {
      guard();
      return (
        permission === "read" ||
        (permission === "link" ? link : !link && !issueDefinitions[name].read)
      );
    },
    review: async (plan) => {
      if (plan.projectDir !== task.projectDir) refuse(stale);
      await ask(issuePreview(plan));
      guard();
      return true;
    },
  });
  if (sensitive(JSON.stringify(result))) refuse("工单结果含疑似密钥，请在工单页核对并移除后再读。");
  if (result && typeof result === "object" && "status" in result && result.status !== "verified")
    return { ...result, nextStep: "尚未完全确认，请先到工单页核对结果，不要重复发送。" };
  return result;
}

type PullCall = Extract<AppCall, { name: `${string}pull${string}` | "ci_logs" | "ci_rerun" }>;
function preview(p: ForgePlan) {
  const a = p.action;
  const where = `${p.account} · ${p.repo.host}/${p.repo.owner}/${p.repo.name}${"number" in a ? ` #${a.number}` : ""} · ${p.private ? "私有" : "公开"}`;
  const title =
    a.kind === "threads"
      ? `处理 ${a.edits.length} 条行内讨论`
      : a.kind === "open"
        ? "新建合并请求"
        : a.kind === "edit"
          ? "修改合并请求"
          : a.kind === "comment"
            ? "发表回复"
            : a.kind === "review"
              ? "提交审查"
              : a.kind === "rerun"
                ? "重新运行检查"
                : "合并代码改动";
  const detail = [
    where,
    `${p.branch ?? ""} → ${p.baseBranch ?? ""} · ${a.head.slice(0, 10)}`,
    ...(a.kind === "threads"
      ? a.edits.map((edit, i) => {
          const t = p.threadTargets?.[i];
          if (!t || t.id !== edit.threadId) refuse(stale);
          const change =
            edit.resolved === undefined ? "" : edit.resolved ? "标为已解决" : "重新打开";
          return [
            `${i + 1}. ${t.path} · ${t.side === "LEFT" ? "原" : "新"}第 ${t.line ?? "—"} 行${t.outdated ? " · 代码已变" : ""} · ${t.id}`,
            t.excerpt,
            edit.body && `回复「${edit.body}」`,
            change,
          ]
            .filter(Boolean)
            .join("\n");
        })
      : []),
    "title" in a ? a.title : undefined,
    a.kind === "open" && a.draft ? "草稿" : undefined,
    a.kind === "review"
      ? { COMMENT: "仅评论", REQUEST_CHANGES: "要求修改", APPROVE: "批准" }[a.verdict]
      : undefined,
    "body" in a ? a.body : undefined,
    a.kind === "merge"
      ? { merge: "合并", squash: "压成一个版本", rebase: "变基" }[a.method]
      : undefined,
    "runId" in a ? `检查 ${a.runId} · 第 ${a.attempt} 次，可能产生费用` : undefined,
    ...p.commits.map((c) => `${c.oid.slice(0, 10)} ${c.subject}`),
    p.hooks?.length ? "会跳过上传脚本" : undefined,
  ]
    .filter(Boolean)
    .join("\n");
  return { title, detail, external: true };
}
export async function pullsAction(
  api: NonNullable<AppServices["forge"]>,
  call: PullCall,
  { task, ask, guard }: ActionScope,
) {
  const { taskId } = task;
  async function locate() {
    const target = await api.target({ taskId });
    guard();
    const repo = target.repo;
    if (!repo || target.workDir !== task.workDir)
      refuse("没有找到当前任务的仓库，请先在合并请求页连接。");
    const connection = await api.connection({ host: repo.host, repo });
    guard();
    const account = connection.active;
    if (
      !account ||
      connection.api !== "ok" ||
      (connection.selected && connection.selected !== account)
    )
      refuse("当前仓库未连接，或选中的账号已变。请在代码托管设置里核对。");
    return { repo, account };
  }
  const dest = await locate();
  const { repo, account } = dest;
  const label = `${account} · ${repo.host}/${repo.owner}/${repo.name}`;
  async function confirm(card: Parameters<typeof ask>[0]) {
    await ask(card);
    if (fingerprint(await locate()) !== fingerprint(dest)) refuse(stale);
    guard();
  }
  switch (call.name) {
    case "list_pulls": {
      const { pulls, more } = await api.list({ ...dest, page: call.args.page ?? 1 });
      return untrusted({ pulls, more }, call.args.offset);
    }
    case "linked_pulls": {
      const { links } = await api.links({});
      return untrusted(
        links.filter(
          (l) =>
            l.taskId === taskId &&
            l.account === account &&
            fingerprint(l.repo) === fingerprint(repo),
        ),
        call.args.offset,
      );
    }
    case "link_pulls":
    case "unlink_pulls": {
      const remove = call.name === "unlink_pulls";
      await confirm({
        title: remove ? "解除合并请求关联" : "关联合并请求",
        detail: `${label}\n${call.args.numbers.map((n) => `#${n}`).join("、")} → ${task.title}`,
        remember: label,
      });
      const done: number[] = [];
      for (const number of call.args.numbers) {
        guard();
        try {
          await api.link({ ...dest, taskId, number, remove });
          done.push(number);
        } catch {
          return {
            done,
            failed: number,
            nextStep: "关联中断，请先查现有关联，核对后只处理剩余项。",
          };
        }
      }
      return { done };
    }
    case "watch_pull":
    case "unwatch_pull": {
      const watch = call.name === "watch_pull" ? call.args.watch : null;
      const { number } = call.args;
      await confirm({
        title: watch ? "关注合并请求" : "停止关注合并请求",
        detail: [
          `${label} #${number}`,
          watch &&
            `到 ${new Date(watch.until).toLocaleString("zh-CN")}，${watch.mode === "notify" ? "只通知" : `最多读 ${watch.budget} 次，会使用额度`}`,
        ]
          .filter(Boolean)
          .join("\n"),
        remember: watch?.mode === "read" ? undefined : label,
      });
      return api.watch({ ...dest, number, taskId, watch });
    }
  }
  let action: ForgeAction;
  if (call.name === "create_pull") {
    const target = await api.target({ taskId });
    if (!target.head || fingerprint(target.repo ?? null) !== fingerprint(repo))
      refuse("请先存一个本机版本，并检查当前仓库。");
    action = {
      ...call.args,
      kind: "open",
      taskId,
      head: target.head,
      draft: call.args.draft ?? false,
    };
  } else {
    const { number } = call.args;
    const detail = await api.detail({ ...dest, number });
    guard();
    const { head, base, checkedAt: _, threads, incomplete, ...rest } = detail;
    const revision = { number, head, base };
    switch (call.name) {
      case "read_pull":
        return untrusted(
          {
            head,
            base,
            incomplete,
            threads: threads.toSorted((a, b) => Number(a.resolved) - Number(b.resolved)),
            ...rest,
          },
          call.args.offset,
        );
      case "ci_logs":
      case "ci_rerun": {
        const { runId, attempt } = call.args;
        if (!detail.runs.some((r) => r.id === runId && r.attempt === attempt)) refuse(stale);
        if (call.name === "ci_logs")
          return untrusted(
            await api.log({ ...dest, ...revision, runId, attempt }),
            call.args.offset,
          );
        action = { ...revision, kind: "rerun", runId, attempt };
        break;
      }
      case "edit_pull":
        action = { ...revision, kind: "edit", title: call.args.title, body: call.args.body };
        break;
      case "reply_pull":
      case "resolve_pull_thread": {
        const args = call.args;
        if (!("threadId" in args) && !("replies" in args)) {
          action = { ...revision, kind: "comment", body: args.body };
          break;
        }
        const items = "replies" in args ? args.replies : [args];
        const edits = items.map((x) => {
          const t = detail.threads.find((t) => t.id === x.threadId);
          if (!t || t.incomplete || (x.version && t.version !== x.version))
            refuse("讨论已变或没有读全，请重新用 read_pull 核对讨论编号和版本。");
          return {
            threadId: t.id,
            version: t.version,
            body: "body" in x ? x.body : undefined,
            resolved: "body" in x ? x.resolve || undefined : (x.resolved ?? true),
          };
        });
        action = { ...revision, kind: "threads", edits };
        break;
      }
      case "review_pull":
        action = {
          ...revision,
          kind: "review",
          verdict: call.args.verdict,
          body: call.args.body,
          lines: [],
        };
        break;
      case "merge_pull":
        action = { ...revision, kind: "merge", method: call.args.method };
        break;
    }
  }
  guard();
  const plan = ForgePlan.parse(await api.plan({ ...dest, action }));
  if (plan.sensitive.length) refuse("包含需要单独核对的文件，请在合并请求页检查。");
  await confirm(preview(plan));
  const receipt = await api.execute({
    planId: plan.planId,
    version: plan.version,
    actionId: randomUUID(),
    hookChoice: plan.hooks?.length ? "skip" : undefined,
  });
  return receipt.outcome === "unknown"
    ? { ...receipt, nextStep: "结果待核对，请先查看合并请求，不要重发。" }
    : receipt;
}
