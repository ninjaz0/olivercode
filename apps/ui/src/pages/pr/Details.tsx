import type { ForgeAction, ForgeDetail, ForgeReceipt, ForgeScope } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button, Empty, Icon, IconButton, LineCount } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Confirm } from "./Confirm.tsx";
import { blank, useDraft } from "./Draft.tsx";
import { Code, EditorWindow, Merge, PendingOrEmpty } from "./Review.tsx";
import {
  Badge,
  Check,
  type Context,
  Dialog,
  date,
  Pending,
  rev,
  same,
  short,
  taskPage,
  useAction,
  useLinks,
} from "./shared.tsx";
import { actions, checks, outcomes, problem, pushBack, t, who } from "./text.ts";
import { Connections, Watch } from "./Watch.tsx";

type Tab = "summary" | "files" | "checks" | "commits" | "guide" | "timeline";
type Window =
  "merge" | "more" | "edit" | "comment" | "review" | "request" | "link" | "watch" | "copy";
type Run = ForgeDetail["runs"][number];
function Logs({ ctx, run, close }: { ctx: Context; run: Run; close: () => void }) {
  const { forge } = useClient(),
    { scope, d } = ctx;
  const q = useResource(
    useCallback(
      () => forge.log({ ...scope, ...rev(d), runId: run.id, attempt: run.attempt }),
      [scope, d, run, forge],
    ),
  );
  return (
    <Dialog close={close} label={run.name} width={780}>
      {q.data ? (
        <>
          {q.data.truncated && <p>{t.truncated}</p>}
          <pre className="pr-prose m">{q.data.text}</pre>
        </>
      ) : (
        <Pending {...q} />
      )}
    </Dialog>
  );
}
function Guide({ ctx, initial }: { ctx: Context; initial?: string }) {
  const { forge } = useClient();
  const { d, scope, taskId } = ctx;
  const [answer, setAnswer] = useState(initial),
    [fallback, setFallback] = useState(false),
    [question, setQuestion] = useState("");
  const { busy, error, run } = useAction();
  function ask(kind: "guide" | "question" | "feedback" | "conflict") {
    if (!taskId) return;
    void run(async () => {
      const r = await forge.assist({
        ...scope,
        ...rev(d),
        taskId,
        kind,
        question: kind === "question" ? question : undefined,
      });
      if (r.head !== d.head) return;
      setAnswer(r.text);
      setFallback(r.source === "files");
    });
  }
  return (
    <div className="pr-pad">
      <div className="pr-row">
        <b className="sp">{t.order}</b>
        <Button size="sm" disabled={!taskId || busy} onClick={() => ask("guide")}>
          <Icon name="spark" size="s" />
          {answer ? t.again : t.getGuide}
        </Button>
      </div>
      <p className="k2">{!taskId ? t.notLinked : fallback ? t.readFallback : t.readOnly}</p>
      {!!taskId && (
        <div className="pr-row">
          {d.mergeable === "conflict" && (
            <Button disabled={busy} onClick={() => ask("conflict")}>
              {t.askConflict}
            </Button>
          )}
          {d.checks === "failed" && (
            <Button disabled={busy} onClick={() => ask("feedback")}>
              {t.askFeedback}
            </Button>
          )}
        </div>
      )}
      {busy && <Pending />}
      {error != null && <p className="rd">{problem(error)}</p>}
      {answer
        ? answer.split(/\n\n+/).map((item, i) => {
            const [first, ...body] = item.split("\n");
            return (
              <div key={item} className="box">
                <div className="dh">
                  <span className="kbd">{i + 1}</span>
                  <b>{first}</b>
                </div>
                {body.length > 0 && <div className="pr-prose">{body.join("\n")}</div>}
              </div>
            );
          })
        : d.files.map((f, i) => (
            <div key={f.path} className="box">
              <div className="dh">
                <span className="kbd">{i + 1}</span>
                <span className="m el sp">{f.path}</span>
                <LineCount added={f.additions} removed={f.deletions} />
              </div>
            </div>
          ))}
      {taskId && (
        <div className="pr-row">
          <input
            className="fld sp"
            value={question}
            aria-label={t.ask}
            placeholder={t.askHint}
            maxLength={1000}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <Button disabled={!question.trim() || busy} onClick={() => ask("question")}>
            {t.ask}
          </Button>
        </div>
      )}
    </div>
  );
}
export function Details({
  scope,
  d,
  taskId,
  initial = "summary",
  merge,
  select,
  refresh,
}: {
  scope: ForgeScope;
  d: ForgeDetail;
  taskId?: string;
  initial?: Tab;
  merge?: boolean;
  select: (n: number) => void;
  refresh: () => void;
}) {
  const links = useLinks().filter((l) => same(l, scope) && l.number === d.number);
  const link = links.find((l) => l.taskId === taskId) ?? links[0];
  const ctx = { scope, d, taskId: link?.taskId ?? taskId };
  const toast = useToast();
  const [tab, setTab] = useState<Tab>(initial),
    [modal, show] = useState<Window | undefined>(merge ? "merge" : undefined),
    [run, setRun] = useState<Run>(),
    [action, plan] = useState<ForgeAction>(),
    [commit, setCommit] = useState<string>();
  const version = rev(d),
    key = { ...scope, ...version };
  const review = useDraft({ ...key, kind: "review" }),
    comment = useDraft({ ...key, kind: "comment" }),
    edit = useDraft({ ...key, kind: "edit" }, { ...blank, title: d.title, body: d.body });
  const form = modal === "edit" ? edit : modal === "comment" ? comment : review;
  const { shell } = useClient();
  const url = `https://${scope.repo.host}/${scope.repo.owner}/${scope.repo.name}/pull/${d.number}`;
  const copy = (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast(t.copied),
      (e) => toast(problem(e)),
    );
  const isOpen = d.state === "open";
  const can = (a: ForgeDetail["access"]["abilities"][number]) => d.access.abilities.includes(a);
  const close = () => show(undefined);
  function done(r: ForgeReceipt) {
    if (
      r.outcome === "done" &&
      action &&
      (action.kind === "review" || action.kind === "edit" || action.kind === "comment")
    )
      (action.kind === "comment" ? comment : form).save(null);
    if (r.outcome === "copied" && r.taskId) {
      taskPage(r.taskId);
      return;
    }
    plan(undefined);
    close();
    toast(outcomes[r.outcome]);
    refresh();
  }
  const runs = (
    <div className="gp">
      {!d.runs.length && (
        <div className="fr">
          <Check state={d.checks} />
        </div>
      )}
      {d.runs.map((r) => (
        <div className="fr pr-run" key={r.id}>
          <Check state={r.state} compact />
          <span className="el">{r.name}</span>
          <span className="sp" />
          <span className="k2 t12">{checks[r.state]}</span>
          {r.state === "failed" && tab !== "checks" && (
            <Button size="sm" kind="primary" onClick={() => setTab("guide")}>
              {t.askFeedback}
            </Button>
          )}
          {(tab === "checks" || r.state === "failed") && (
            <Button size="sm" onClick={() => setRun(r)}>
              {t.log}
            </Button>
          )}
          {isOpen &&
            tab === "checks" &&
            can("run") &&
            (r.state === "failed" || r.state === "approval") && (
              <Button
                size="sm"
                onClick={() =>
                  plan({
                    kind: r.state === "failed" ? "rerun" : "approveRun",
                    ...version,
                    runId: r.id,
                    attempt: r.attempt,
                  })
                }
              >
                {r.state === "failed" ? t.rerun : t.approveRun}
              </Button>
            )}
        </div>
      ))}
    </div>
  );
  const timeline = (all: boolean) =>
    d.timeline
      .filter((x) => all || x.body)
      .map((e) => (
        <div className="gp pr-event" key={e.id}>
          <b>{who(e.author)}</b> <span className="k2 t12">{date(e.at)}</span>
          <div className="pr-prose">{e.body || e.kind}</div>
        </div>
      ));
  const extra = (kind: "ready" | "draft" | "revert" | "close" | "reopen" | "deleteBranch") => (
    <Button
      kind={kind === "deleteBranch" ? "danger" : undefined}
      onClick={() => plan({ kind, ...version })}
    >
      {actions[kind]}
    </Button>
  );
  return (
    <div className="pd2">
      <div className="ph pr-head">
        <b className="el">{d.title}</b>
        <span className="k2 n">#{d.number}</span>
        <Badge p={d} />
        <span className="sp" />
        {link ? (
          <Button size="sm" kind="outline" onClick={() => taskPage(link.taskId)}>
            {t.task}
          </Button>
        ) : (
          <Button size="sm" kind="outline" onClick={() => show("copy")}>
            {t.copy}
          </Button>
        )}
        {isOpen && can("review") && (
          <Button size="sm" onClick={() => show("review")}>
            {t.review} {review.draft.lines.length || ""}
            <Icon name="cd" size="xs" />
          </Button>
        )}
        {isOpen && can("merge") && (
          <Button size="sm" kind="primary" onClick={() => show("merge")}>
            {t.merge}
            <Icon name="cd" size="xs" />
          </Button>
        )}
        <IconButton size="sm" icon="more" label={t.more} onClick={() => show("more")} />
      </div>
      <div className="tl">
        <div className="tabs">
          {(["summary", "files", "checks", "commits", "timeline", "guide"] as const).map((x) => (
            <button
              type="button"
              key={x}
              aria-pressed={tab === x}
              onClick={() => {
                setTab(x);
                setCommit(undefined);
              }}
            >
              {t[x]}
              {x === "files" && <span className="k2 n">{d.files.length}</span>}
            </button>
          ))}
        </div>
        <span className="sp" />
        <span className="k2 m t12 el" title={`${d.headBranch} → ${d.baseBranch}`}>
          {d.headBranch} → {d.baseBranch}
        </span>
        <LineCount added={d.additions} removed={d.deletions} />
      </div>
      <div className="pb" key={tab}>
        {!!d.incomplete.length && (
          <div className="pr-partial k2 t12">
            {t.partial} ·{" "}
            {d.incomplete
              .map(
                (x) =>
                  ({
                    files: t.files,
                    commits: t.commits,
                    timeline: t.timeline,
                    runs: t.checks,
                    artifacts: t.artifacts,
                    viewed: t.seen,
                    stack: t.stack,
                  })[x],
              )
              .join("、")}
          </div>
        )}
        {tab === "summary" && (
          <div className="pr-pad">
            <div className="say pr-prose">{d.body || d.title}</div>
            {d.mergeable === "conflict" && (
              <div className="pr-row rd">
                <b className="sp">{t.conflict}</b>
                <Button size="sm" onClick={() => setTab("guide")}>
                  {t.askConflict}
                </Button>
              </div>
            )}
            <div className="gh">{t.checks}</div>
            {runs}
            <div className="gh">{t.reviewers}</div>
            <div className="gp">
              <div className="fr">
                <Check
                  state={
                    d.review === "approved" ? "passed" : d.review === "changes" ? "failed" : "none"
                  }
                  compact
                />
                <span className="el">{d.reviewers.map(who).join("、") || t.notYet}</span>
                <span className="sp" />
                <span className="k2 t12">
                  {d.review === "approved"
                    ? t.approved
                    : d.review === "changes"
                      ? t.changes
                      : t.notYet}
                </span>
                {isOpen && can("request") && (
                  <IconButton
                    size="sm"
                    icon="plus"
                    label={t.request}
                    onClick={() => show("request")}
                  />
                )}
              </div>
            </div>
            {d.stack.length > 1 && (
              <>
                <div className="gh">{t.stack}</div>
                <div className="gp">
                  {d.stack.map((p) => (
                    <button
                      className="fr"
                      type="button"
                      key={p.number}
                      onClick={() => select(p.number)}
                    >
                      <Icon name="branch" size="s" />#{p.number}{" "}
                      <span className={p.number === d.number ? "b el" : "el"}>{p.title}</span>
                      <span className="sp" />
                      <Check state={p.checks} compact />
                    </button>
                  ))}
                </div>
              </>
            )}
            {d.timeline.some((e) => e.body) && <div className="gh">{t.discussion}</div>}
            {timeline(false)}
            {can("comment") &&
              (comment.pending ?? (
                <div className="pr-note">
                  <textarea
                    aria-label={t.newComment}
                    placeholder={t.say}
                    rows={comment.draft.body.includes("\n") ? 3 : 1}
                    value={comment.draft.body}
                    maxLength={60000}
                    onChange={(e) => comment.update({ body: e.target.value })}
                  />
                  <Button
                    size="sm"
                    kind="primary"
                    disabled={!!comment.error || !comment.draft.body.trim()}
                    onClick={() => plan({ kind: "comment", ...version, body: comment.draft.body })}
                  >
                    {t.sendNow}
                  </Button>
                </div>
              ))}
            <div className="pr-row">
              {can("comment") && (
                <Button size="sm" onClick={() => show("comment")}>
                  <Icon name="msg" size="s" />
                  {t.newComment}
                </Button>
              )}
              <span className="sp" />
              {link && isOpen && (
                <Button size="sm" onClick={() => show("watch")}>
                  <Icon name="clock" size="s" />
                  {link.watch ? t.observing : t.watch}
                </Button>
              )}
              <Button size="sm" kind="outline" onClick={() => show("link")}>
                {link ? t.linked : t.link}
              </Button>
            </div>
          </div>
        )}
        {tab === "files" && (
          <>
            {commit && (
              <div className="fr">
                <Button
                  size="sm"
                  onClick={() => {
                    setTab("commits");
                    setCommit(undefined);
                  }}
                >
                  {t.back}
                </Button>
                {short(commit)}
              </div>
            )}
            <Code
              ctx={ctx}
              commit={commit}
              plan={plan}
              note={(l) => {
                review.update({ lines: [...review.draft.lines, l] });
                show("review");
              }}
            />
          </>
        )}
        {tab === "checks" && (
          <div className="pr-pad">
            {runs}
            <div className="gh">{t.artifacts}</div>
            {d.artifacts.length ? (
              <div className="gp">
                {d.artifacts.map((x) => (
                  <div key={x.id} className="fr">
                    <Icon name="box" size="s" />
                    <span className="el sp">{x.name}</span>
                    <span className="k2 t12">
                      {x.expired ? t.expired : `${Math.ceil(x.bytes / 1024)} KB`}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <PendingOrEmpty />
            )}
          </div>
        )}
        {tab === "commits" && (
          <div className="pr-pad">
            {d.commits.length ? (
              d.commits.map((x) => (
                <button
                  type="button"
                  className="fr"
                  key={x.oid}
                  onClick={() => {
                    setCommit(x.oid);
                    setTab("files");
                  }}
                >
                  <Icon name="branch" size="s" />
                  <span className="sp el">{x.subject}</span>
                  <span className="k2 t12">
                    {who(x.author)} · {short(x.oid)}
                  </span>
                </button>
              ))
            ) : (
              <PendingOrEmpty />
            )}
          </div>
        )}
        {tab === "timeline" && (
          <div className="pr-pad">
            {d.timeline.length ? timeline(true) : <Empty>{t.emptyPart}</Empty>}
          </div>
        )}
        {tab === "guide" && <Guide ctx={{ ...ctx, taskId: link?.taskId }} />}
      </div>
      {run && <Logs ctx={ctx} run={run} close={() => setRun(undefined)} />}
      {!action && modal === "merge" && <Merge d={d} close={close} plan={plan} />}
      {modal === "watch" && link && <Watch link={link} close={close} />}
      {(modal === "link" || modal === "copy") && (
        <Connections
          ctx={ctx}
          close={close}
          copy={
            modal === "copy" ? (id) => plan({ kind: "copy", ...version, taskId: id }) : undefined
          }
        />
      )}
      {!action && modal === "more" && (
        <Dialog label={t.more} close={close}>
          <p>{pushBack[d.canPushBack]}</p>
          <div className="pr-row">
            <Button
              size="sm"
              onClick={() => void shell.openUrl({ url }).catch((e) => toast(problem(e)))}
            >
              {t.browse}
            </Button>
            <Button size="sm" onClick={() => copy(url)}>
              {t.copyUrl}
            </Button>
            <Button size="sm" onClick={() => copy(String(d.number))}>
              {t.copyNumber}
            </Button>
          </div>
          <Button onClick={() => show("copy")}>{t.copy}</Button>
          <Button onClick={() => show("link")}>{t.link}</Button>
          {isOpen && can("request") && <Button onClick={() => show("request")}>{t.request}</Button>}
          {isOpen && can("edit") && (
            <>
              <Button onClick={() => show("edit")}>{t.edit}</Button>
              {extra(d.draft ? "ready" : "draft")}
              {extra("close")}
            </>
          )}
          {d.state === "closed" && can("edit") && extra("reopen")}
          {d.state === "merged" && can("revert") && extra("revert")}
          {d.state === "merged" &&
            can("deleteBranch") &&
            d.canPushBack === "allowed" &&
            extra("deleteBranch")}
        </Dialog>
      )}
      {(modal === "comment" || modal === "review" || modal === "request" || modal === "edit") && (
        <EditorWindow mode={modal} d={d} form={form} close={close} plan={plan} />
      )}
      {action && (
        <Confirm scope={scope} action={action} close={() => plan(undefined)} done={done} />
      )}
    </div>
  );
}
