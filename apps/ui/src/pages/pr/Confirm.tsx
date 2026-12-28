import type { ForgeAction, ForgePlan, ForgeReceipt, ForgeScope } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button } from "../../kit/basic.tsx";
import { useConnection } from "../git/Connection.tsx";
import { type Choice, required, Scripts } from "../git/Permissions.tsx";
import { Dialog, Pending, repository, short, useAction } from "./shared.tsx";
import { actions, methods, outcomes, problem, pushBack, t } from "./text.ts";

function Summary({ p }: { p: ForgePlan }) {
  const a = p.action;
  const op = a.kind === "stack" ? a.operation : a.kind;
  return (
    <>
      <div className="path">
        <div className="f">
          <b className="sp">{repository(p.repo)}</b>
          <span>{p.private ? t.private : t.public}</span>
        </div>
        <div>
          @{p.account} ·{" "}
          {p.existing ? `#${p.existing}` : "number" in a ? `#${a.number}` : actions[a.kind]}
        </div>
        <div className="m">
          {p.source && repository(p.source) !== repository(p.repo)
            ? `${repository(p.source)} / `
            : ""}
          {p.branch} · {short(a.head)}{" "}
          {p.baseBranch && (
            <>
              → {p.baseBranch} · {p.base && short(p.base)}
            </>
          )}
        </div>
      </div>
      {p.existing && <p>{t.existing}</p>}
      {p.localOnly && <p>{t.local}</p>}
      {"title" in a && <b>{a.title}</b>}
      {"body" in a && a.body && <div className="pr-prose">{a.body}</div>}
      {a.kind === "threads" &&
        a.edits.map((edit, i) => {
          const x = p.threadTargets?.[i];
          return (
            <div key={edit.threadId}>
              <b>
                {x?.path} · {x?.side === "LEFT" ? t.left : t.right} {x?.line} {t.line}{" "}
                {x?.outdated && t.outdated}
              </b>
              <div className="k2 pr-prose">{x?.excerpt}</div>
              {edit.body && (
                <div className="pr-prose">
                  {t.reply}　{edit.body}
                </div>
              )}
              {edit.resolved !== undefined && <b>{edit.resolved ? t.resolve : t.reopenThread}</b>}
            </div>
          );
        })}
      {a.kind === "review" && (
        <>
          <b>{{ COMMENT: t.comment, APPROVE: t.approve, REQUEST_CHANGES: t.changes }[a.verdict]}</b>
          {a.lines.map((l) => (
            <div className="pr-prose" key={JSON.stringify(l)}>
              {l.path} · {l.line}　{l.body}
            </div>
          ))}
        </>
      )}
      {a.kind === "open" && a.maintainers && <p>允许项目维护者修改我的分支</p>}
      {a.kind === "maintainers" && (
        <p>
          {a.allow
            ? "允许目标项目的维护者向上面的来源分支提交改动。"
            : "收回这个合并请求授予维护者的分支修改权限。"}
        </p>
      )}
      {a.kind === "copy" && a.reviewTask && <p>新建审查任务并填入待确认的修改要求</p>}
      {p.mergeMessage !== undefined && (
        <>
          <b>合并说明</b>
          <div className="pr-prose">{p.mergeMessage || "（空）"}</div>
        </>
      )}
      {a.kind === "open" && a.draft && <p>{t.openDraft}</p>}
      {a.kind === "view" && <p>{a.path}</p>}
      {a.kind === "request" && <p>{a.reviewers.join("、")}</p>}
      {"runId" in a && (
        <p>
          #{a.runId} · {t.run}
          {a.attempt}
          {t.attempt}
        </p>
      )}
      {a.kind === "replay" && (
        <>
          <p className="am">
            将从底层开始变基并改写这些网上分支的历史，可能重新触发检查。任一分支有冲突就全部停止。
          </p>
          <div className="m">{p.replayBranches?.join(" → ")}</div>
          {a.layers.map((l, i) => (
            <p key={l.number}>
              #{l.number} · {p.replayBranches?.[i + 1]} · {short(l.head)}
            </p>
          ))}
        </>
      )}
      {a.kind === "stack" && (
        <>
          <b>{actions[a.operation]}</b>
          <p>{a.layers.map((l) => `#${l.number} · ${short(l.head)}`).join(" → ")}</p>
          <p>{t.stackHint}</p>
        </>
      )}
      {"method" in a && ["auto", "merge"].includes(op) && <b>{methods[a.method]}</b>}
      {p.bind && <p>{t.bind}</p>}
      {a.kind === "copy" && (
        <>
          <p>{t.copyHint}</p>
          <p>
            {p.canPushBack && pushBack[p.canPushBack]} {t.copyOnly}
          </p>
        </>
      )}
      {p.commits.length > 0 && (
        <>
          <b>
            {t.history} · {p.commits.length}
          </b>
          <div className="gp pr-history">
            {p.commits.map((c) => (
              <div className="fr" key={c.oid}>
                <span className="sp el">{c.subject}</span>
                <span className="el">{c.author}</span>
                <span className="m k2">{short(c.oid)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {op === "upload" ? (
        <p>{t.uploadHint}</p>
      ) : op === "publish" ? (
        <p>{t.openHint}</p>
      ) : op === "deleteBranch" ? (
        <p>{t.deleteHint}</p>
      ) : op === "revert" ? (
        <p>{t.revertHint}</p>
      ) : op === "auto" || op === "queue" ? (
        <p>{t.autoHint}</p>
      ) : op === "merge" ? (
        <p>{t.mergeHint}</p>
      ) : op === "rerun" || op === "approveRun" ? (
        <p>{t.runHint}</p>
      ) : null}
    </>
  );
}
export function Confirm({
  scope,
  action,
  close,
  done,
  prepared,
}: {
  scope: ForgeScope;
  action: ForgeAction;
  close: () => void;
  done: (r: ForgeReceipt) => void;
  prepared?: ForgePlan;
}) {
  const { forge } = useClient();
  const plan = useCallback(() => forge.plan({ ...scope, action }), [forge, scope, action]);
  const q = useResource(prepared ? null : plan);
  const p = prepared ?? q.data;
  const [rewrite, setRewrite] = useState(false),
    [pub, setPub] = useState(false),
    [checked, setChecked] = useState(false),
    [choice, setChoice] = useState<Choice>(),
    [id, setId] = useState(""),
    [receipt, setReceipt] = useState<ForgeReceipt>();
  const { run, error, busy } = useAction();
  const connection = useConnection(p?.planId ?? "", busy, p?.copyConnection);
  const submit = () =>
    run(async () => {
      if (!p) return;
      const actionId = crypto.randomUUID();
      setId(actionId);
      const copyAccess = p.copyConnection ? await connection.ask(actionId) : undefined;
      if (copyAccess === null) return;
      const r = await forge.execute({
        copyAccess,
        actionId,
        planId: p.planId,
        version: p.version,
        confirmPublic: pub,
        confirmRewrite: rewrite,
        checkedSensitive: checked,
        hookChoice: choice,
      });
      if (r.outcome === "unknown" || r.linked === false || r.layers || r.outcome === "unchanged")
        setReceipt(r);
      else done(r);
    });
  // Name what the button does. "Handle discussion" would hide that a reply is posted.
  const label =
    action.kind === "view" && !action.viewed
      ? t.unmark
      : action.kind === "threads"
        ? action.edits.some((e) => e.body)
          ? t.sendReply
          : action.edits.every((e) => e.resolved === false)
            ? t.reopenThread
            : t.resolve
        : actions[action.kind];
  const publicHistory =
    (action.kind === "publish" && action.public) ||
    (action.kind === "upload" && !!p?.repo.site && !p.private);
  const danger = action.kind === "replay" || action.kind === "deleteBranch" || publicHistory;
  return (
    <Dialog label={receipt ? t.result : label} close={close} busy={busy} error={error}>
      {receipt ? (
        <>
          <p>{outcomes[receipt.outcome]}</p>
          {receipt.linked === false && <p>{t.linkFailed}</p>}
          {receipt.threads?.map((x) => (
            <p key={x.threadId}>
              {x.replied && t.replyPosted} {x.reason && problem({ code: x.reason })}
            </p>
          ))}
          {receipt.layers?.map((r) => (
            <p key={r.number}>
              #{r.number} · {outcomes[r.outcome]}
            </p>
          ))}
          <Button onClick={() => done(receipt)}>{t.close}</Button>
        </>
      ) : (
        <>
          {!p ? (
            <Pending error={q.error} retry={q.retry} />
          ) : (
            <>
              <Summary p={p} />
              {connection.prompt}
              <Scripts hooks={p.hooks} choice={choice} setChoice={setChoice} busy={busy} />
              {!!p.sensitive.length && (
                <>
                  <b className="rd">{t.sensitive}</b>
                  <p>{p.sensitive.join("、")}</p>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => setChecked(e.target.checked)}
                    />{" "}
                    {t.checked}
                  </label>
                </>
              )}
              {action.kind === "replay" && (
                <label>
                  <input
                    type="checkbox"
                    checked={rewrite}
                    onChange={(e) => setRewrite(e.target.checked)}
                  />{" "}
                  我确认改写以上分支的历史
                </label>
              )}
              {publicHistory && (
                <label>
                  <input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} />{" "}
                  {t.publicCheck}
                </label>
              )}
            </>
          )}
          <div className="bs">
            <Button
              onClick={() => (busy ? void forge.cancel({ actionId: id }).catch(() => {}) : close())}
            >
              {busy ? t.stop : t.cancel}
            </Button>
            {error != null ? (
              <Button
                onClick={() => {
                  close();
                }}
              >
                {t.back}
              </Button>
            ) : (
              <Button
                kind={danger ? "danger" : "primary"}
                disabled={
                  (action.kind === "replay" && !rewrite) ||
                  connection.blocked ||
                  !p ||
                  busy ||
                  (!!p.sensitive.length && !checked) ||
                  !!required(p.hooks, choice) ||
                  (publicHistory && !pub)
                }
                onClick={submit}
              >
                {p?.existing
                  ? t.link
                  : action.kind === "threads"
                    ? label
                    : actions[action.kind === "stack" ? action.operation : action.kind]}
              </Button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}
