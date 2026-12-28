import type { ForgeAction, ForgeDetail, ForgeReceipt, ForgeScope } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp } from "../../app/store.ts";
import { draftFor } from "../../composer/draft.ts";
import { useResource } from "../../diff/queries.ts";
import { Button, Empty, Icon, IconButton, LineCount } from "../../kit/basic.tsx";
import type { IconName } from "../../kit/icons.ts";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { Cleanup } from "./Cleanup.tsx";
import { Confirm } from "./Confirm.tsx";
import { blank, useDraft } from "./Draft.tsx";
import { Code, EditorWindow, Merge, PendingOrEmpty } from "./Review.tsx";
import { feedbackPrompt } from "./selection.ts";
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
  "fix" | "merge" | "edit" | "comment" | "review" | "request" | "link" | "watch" | "copy";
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
  const agentId = useApp((s) => (taskId ? s.tasks.get(taskId)?.agentId : undefined));
  const models = useApp((s) => (agentId ? s.agents.get(agentId)?.status.models : undefined));
  const [modelId, setModel] = useState("");
  const saved = useResource(
    useCallback(() => forge.guide({ ...scope, ...rev(d) }), [forge, scope, d]),
  );
  const [response, setAnswer] = useState(initial),
    [fallback, setFallback] = useState(false),
    [question, setQuestion] = useState("");
  const { busy, error, run } = useAction();
  const answer = response ?? saved.data?.text;
  function ask(kind: "guide" | "question" | "feedback" | "conflict") {
    if (!taskId) return;
    void run(async () => {
      const r = await forge.assist({
        ...scope,
        ...rev(d),
        taskId,
        kind,
        modelId: modelId || undefined,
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
        {models && models.length > 0 && (
          <select
            aria-label={t.guideModel}
            disabled={busy}
            value={modelId}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">{t.taskModel}</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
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
  threadId,
  merge,
  select,
  refresh,
}: {
  scope: ForgeScope;
  d: ForgeDetail;
  taskId?: string;
  initial?: Tab;
  threadId?: string;
  merge?: boolean;
  select: (n: number) => void;
  refresh: (id?: string) => void;
}) {
  const links = useLinks().filter((l) => same(l, scope) && l.number === d.number);
  const link = links.find((l) => l.taskId === taskId) ?? links[0];
  const ctx = { scope, d, taskId: link?.taskId ?? taskId };
  const toast = useToast();
  const openThreads = d.threads.filter((t) => !t.resolved);
  const [focusThread, focus] = useState(threadId);
  const [tab, setTab] = useState<Tab>(initial),
    [modal, show] = useState<Window | undefined>(merge ? "merge" : undefined),
    [menu, setMenu] = useState<Anchor>(),
    [run, setRun] = useState<Run>(),
    [action, plan] = useState<ForgeAction>(),
    [commit, setCommit] = useState<string>();
  const version = rev(d),
    key = { ...scope, ...version };
  const review = useDraft({ ...key, kind: "review" }),
    comment = useDraft({ ...key, kind: "comment" }),
    edit = useDraft({ ...key, kind: "edit" }, { ...blank, title: d.title, body: d.body });
  const form = modal === "edit" ? edit : modal === "comment" ? comment : review;
  const client = useClient();
  const { shell } = client;
  const task = useApp((s) => link && s.tasks.get(link.taskId));
  const url =
    d.webUrl ??
    `https://${scope.repo.host}/${scope.repo.owner}/${scope.repo.name}/pull/${d.number}`;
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
      if (action?.kind === "copy" && action.reviewTask) {
        const draft = draftFor(client, r.taskId);
        draft.insert(feedbackPrompt(d));
        draft.requestFocus(true);
      }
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
          {!scope.repo.site && (tab === "checks" || r.state === "failed") && (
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
  const entry = (label: string, icon: IconName, onClick: () => void) => (
    <button
      type="button"
      className="mi"
      onClick={() => {
        setMenu(undefined);
        onClick();
      }}
    >
      <Icon name={icon} />
      {label}
    </button>
  );
  const extra = (
    kind: "ready" | "draft" | "revert" | "close" | "reopen" | "deleteBranch",
    icon: IconName,
  ) => entry(actions[kind], icon, () => plan({ kind, ...version }));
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
          !scope.repo.site && (
            <Button size="sm" kind="outline" onClick={() => show("copy")}>
              {t.copy}
            </Button>
          )
        )}
        <Cleanup task={task} d={d} />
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
        <IconButton
          size="sm"
          icon="more"
          label={t.more}
          onClick={(e) => setMenu(anchorOf(e.currentTarget))}
        />
      </div>
      <div className="tl">
        <div className="tabs">
          {(["summary", "files", "checks", "commits", "timeline", "guide"] as const)
            .filter((x) => !scope.repo.site || x !== "commits")
            .map((x) => (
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
                    threads: t.codeThreads,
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
            {!!openThreads.length && (
              <div className="pr-row">
                <Button
                  size="sm"
                  onClick={() => {
                    focus(openThreads[0]?.id);
                    setCommit(undefined);
                    setTab("files");
                  }}
                >
                  <Icon name="msg" size="s" />
                  {openThreads.length} {t.awaiting}
                </Button>
                {isOpen && d.source && (
                  <Button size="sm" kind="outline" onClick={() => show("fix")}>
                    {t.fix}
                  </Button>
                )}
              </div>
            )}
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
              focusThread={focusThread}
              refresh={refresh}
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
            {!scope.repo.site && (
              <>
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
              </>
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
      {!action && modal === "merge" && (
        <Merge d={d} taskId={ctx.taskId} close={close} plan={plan} />
      )}
      {modal === "watch" && link && <Watch link={link} close={close} />}
      {!action && (modal === "link" || modal === "copy" || modal === "fix") && (
        <Connections
          ctx={ctx}
          close={close}
          copy={
            modal !== "link"
              ? (id) => plan({ kind: "copy", ...version, taskId: id, reviewTask: modal === "fix" })
              : undefined
          }
        />
      )}
      {menu && (
        <Popover
          anchor={menu}
          width={260}
          align="end"
          label={t.more}
          onClose={() => setMenu(undefined)}
        >
          {entry(
            t.browse,
            "ext",
            () => void shell.openUrl({ url }).catch((e) => toast(problem(e))),
          )}
          {entry(t.copyUrl, "copy", () => copy(url))}
          {entry(t.copyNumber, "copy", () => copy(String(d.number)))}
          <div className="sep" />
          {!scope.repo.site && entry(t.copy, "fork", () => show("copy"))}
          {isOpen && d.source && entry(t.fix, "pen", () => show("fix"))}
          {entry(t.link, "pin", () => show("link"))}
          {isOpen && can("request") && entry(t.request, "msg", () => show("request"))}
          {can("edit") && (isOpen || d.state === "closed") && <div className="sep" />}
          {isOpen && can("edit") && (
            <>
              {entry(t.edit, "pen", () => show("edit"))}
              {d.maintainerCanModify !== undefined &&
                d.author === scope.account &&
                d.canPushBack === "fork" &&
                entry(
                  d.maintainerCanModify ? "收回维护者修改权限" : "允许项目维护者修改我的分支",
                  "shield",
                  () => plan({ kind: "maintainers", ...version, allow: !d.maintainerCanModify }),
                )}
              {extra(d.draft ? "ready" : "draft", d.draft ? "check" : "file")}
              {extra("close", "x")}
            </>
          )}
          {d.state === "closed" && can("edit") && extra("reopen", "redo")}
          {d.state === "merged" && can("revert") && extra("revert", "undo")}
          {d.state === "merged" &&
            can("deleteBranch") &&
            d.canPushBack === "allowed" &&
            extra("deleteBranch", "trash")}
          {!scope.repo.site && isOpen && (
            <small className="k2 pr-menu-note">{pushBack[d.canPushBack]}</small>
          )}
        </Popover>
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
