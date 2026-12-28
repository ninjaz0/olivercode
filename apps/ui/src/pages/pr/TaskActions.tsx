import {
  type ForgeAction,
  type ForgePlan,
  type ForgeReceipt,
  ForgeRepo,
  type ForgeScope,
  gitPreferences,
  type Task,
} from "@olivercode/contracts";
import { type ComponentProps, useCallback, useMemo, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { GitFooter } from "../git/Branch.tsx";
import { Commit, Transfer } from "../git/Commit.tsx";
import { useConnection } from "../git/Connection.tsx";
import { ReviewAddress } from "../git/RepoLinks.tsx";
import { Confirm } from "./Confirm.tsx";
import { useDraft, Write } from "./Draft.tsx";
import { Settings } from "./Settings.tsx";
import { Dialog, openPull, Pending, repository, useAction } from "./shared.tsx";
import { code, outcomes, problem, t } from "./text.ts";
import { pullFiles, safe } from "./writing.ts";

function Description({
  task,
  scope,
  head,
  main,
  upload,
  close,
}: {
  task: Task;
  scope: ForgeScope;
  head: string;
  main: string;
  upload: () => void;
  close: () => void;
}) {
  const { git } = useClient();
  const [base, setBase] = useState(main),
    [draft, setDraft] = useState(false),
    [action, setAction] = useState<ForgeAction>();
  const [maintainers, setMaintainers] = useState(false);
  const { settings } = useSettings();
  const { useTemplate, style } = gitPreferences(settings, task.projectDir);
  const q = useResource(
    useCallback(
      () => pullFiles(git, task.workDir, head, base, { useTemplate, style }),
      [git, task.workDir, head, base, useTemplate, style],
    ),
  );
  const template = useTemplate !== false ? q.data?.context?.template : undefined;
  const form = useDraft(
    { ...scope, number: 0, head, kind: "open" },
    {
      title: safe(task.title) ? task.title.slice(0, 256) : "",
      body: template ?? "",
      lines: [],
      verdict: "COMMENT",
    },
  );

  const { title, body } = form.draft;
  return (
    <Dialog label={t.open} close={close} error={form.error}>
      {form.pending ?? (
        <>
          <p>{repository(scope.repo)}</p>
          <label>
            {t.base}
            <input className="fld" value={base} onChange={(e) => setBase(e.target.value)} />
          </label>
          <input
            aria-label={t.subject}
            placeholder={t.subject}
            className="fld"
            maxLength={256}
            value={title}
            onChange={(e) => form.update({ title: e.target.value })}
          />
          <textarea
            aria-label={t.body}
            placeholder={t.body}
            className="fld"
            rows={6}
            value={body}
            maxLength={60000}
            onChange={(e) => form.update({ body: e.target.value })}
          />
          {template && body !== template && !body.trim() && (
            <Button size="sm" onClick={() => form.update({ body: template })}>
              填入仓库模板
            </Button>
          )}
          <label>
            <input
              type="checkbox"
              checked={maintainers}
              onChange={(e) => setMaintainers(e.target.checked)}
            />{" "}
            允许项目维护者修改我的分支
          </label>
          <div className="pr-row">
            <label className="sp">
              <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />{" "}
              {t.openDraft}
            </label>
            <Write
              purpose="pull_request"
              task={task}
              items={q.data?.items ?? []}
              context={q.data?.context}
              apply={(body) => form.update({ body })}
            />
          </div>
          {q.error != null ? (
            <p className="k2 t12">{t.noBranch}</p>
          ) : (
            q.data?.reason && <p className="k2 t12">{q.data.reason}</p>
          )}
          <span className="k2 t12">{form.saved}</span>
          <div className="bs">
            <Button onClick={upload}>{t.upload}</Button>
            <Button onClick={close}>{t.cancel}</Button>
            <Button
              kind="primary"
              disabled={!!form.error || !title.trim() || !base}
              onClick={() =>
                setAction({
                  kind: "open",
                  taskId: task.taskId,
                  head,
                  baseBranch: base,
                  title,
                  body,
                  draft,
                  maintainers,
                })
              }
            >
              {t.plan}
            </Button>
          </div>
          {action && (
            <Confirm
              action={action}
              scope={scope}
              close={() => setAction(undefined)}
              done={(r) => {
                if ((r.outcome === "opened" || r.outcome === "existing") && r.number) {
                  if (r.outcome === "opened") form.save(null);
                  close();
                  openPull({ repo: scope.repo, taskId: task.taskId, number: r.number });
                } else setAction(undefined);
              }}
            />
          )}
        </>
      )}
    </Dialog>
  );
}
type Mode = "publish" | "open" | "upload" | "commit";
export function Create({
  task,
  mode,
  close,
  expected,
}: {
  task: Task;
  mode: Mode;
  close: () => void;
  expected?: string;
}) {
  const { forge, git } = useClient(),
    toast = useToast();
  const [created, setCreated] = useState(false);
  const [step, setStep] = useState(mode),
    [head, setHead] = useState(expected),
    [name, setName] = useState(""),
    [pub, setPublic] = useState(false),
    [host, setHost] = useState("github.com"),
    [transfer, setTransfer] = useState(false);
  const [action, setAction] = useState<ForgeAction>();
  const [prepared, setPrepared] = useState<ForgePlan>();
  const [operation, setOperation] = useState("");
  const plan = useAction();
  const target = useResource(
    useCallback(() => forge.target({ taskId: task.taskId }), [forge, task.taskId]),
    head,
  );
  const project = target.data,
    repo = project?.repo;
  const lookup = useCallback(
    () => forge.connection({ host: repo?.host ?? host, repo }),
    [forge, host, repo],
  );
  const connection = useResource(project ? lookup : null);
  const actor = connection.data?.active;
  const scope = useMemo(() => {
    if (!actor) return;
    const value = repo ?? ForgeRepo.safeParse({ host, owner: actor, name }).data;
    return value ? { repo: value, account: actor } : undefined;
  }, [host, repo, name, actor]);
  const oid = head ?? project?.head;
  const url =
    project?.url ??
    (scope ? `https://${scope.repo.host}/${scope.repo.owner}/${scope.repo.name}.git` : "");
  const login = useConnection(url, plan.busy);
  function dismiss() {
    setAction(undefined);
    setPrepared(undefined);
  }
  function upload() {
    if (!scope || !oid || !url) return;
    void plan.run(async () => {
      const actionId = crypto.randomUUID();
      setOperation(actionId);
      const access = await login.ask(actionId);
      if (access === null) return;
      const action = { kind: "upload", taskId: task.taskId, head: oid } as const;
      const prepared = await forge.plan({ ...scope, action, access, actionId });
      setPrepared(prepared);
      setAction(action);
    });
  }
  function finish(r: ForgeReceipt) {
    dismiss();
    toast(outcomes[r.outcome]);
    if (r.outcome === "created") {
      setCreated(true);
      setStep("upload");
    }
    if (r.outcome === "uploaded") setStep("open");
  }
  if (step === "commit")
    return (
      <Commit
        task={task}
        close={close}
        upload
        onCommitted={(id) => {
          setHead(id);
          setStep("upload");
        }}
      />
    );
  if (transfer)
    return (
      <Transfer
        workDir={task.workDir}
        expectedHead={oid}
        close={() => {
          target.retry();
          setTransfer(false);
          setStep("open");
        }}
      />
    );
  const publish = !repo && !created;
  if (!project)
    return (
      <Dialog label={t.title} close={close}>
        <Pending {...target} />
      </Dialog>
    );
  if (!oid || (head && head !== project.head))
    return (
      <Dialog label={t.title} close={close}>
        <p>{head ? t.changed : problem({ code: "no_commits" })}</p>
      </Dialog>
    );
  if (step === "open" && scope && repo && connection.data?.api === "ok")
    return (
      <Description
        task={task}
        scope={scope}
        head={oid}
        main={connection.data.access?.defaultBranch ?? "main"}
        upload={() => setStep("upload")}
        close={close}
      />
    );
  return (
    <Dialog
      label={publish ? t.publish : t.upload}
      close={close}
      busy={plan.busy}
      error={plan.error}
    >
      {!repo && (
        <label>
          {t.host}
          <input
            className="fld"
            value={host}
            disabled={!publish || plan.busy}
            onChange={(e) => setHost(e.target.value.toLowerCase())}
          />
        </label>
      )}
      {!connection.data ? (
        <Pending {...connection} />
      ) : connection.data.api !== "ok" ? (
        <Settings repo={repo} changed={connection.retry} />
      ) : (
        <>
          <p>
            @{actor} · {project.branch} · {oid.slice(0, 8)}
          </p>
          {!repo ? (
            <label>
              {t.newRepo}
              <input
                className="fld"
                value={name}
                disabled={!publish || plan.busy}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          ) : (
            <p>{repository(repo)}</p>
          )}
          {publish && (
            <label>
              <input
                type="checkbox"
                disabled={plan.busy}
                checked={pub}
                onChange={(e) => setPublic(e.target.checked)}
              />{" "}
              {t.public} · {pub ? t.publicCheck : t.private}
            </label>
          )}
          <p>{publish ? t.openHint : t.uploadHint}</p>
          {login.prompt}
          {plan.busy && (
            <Button
              onClick={() => {
                void git.cancel({ actionId: operation }).catch(() => {});
                void forge.cancel({ actionId: operation }).catch(() => {});
              }}
            >
              {t.stop}
            </Button>
          )}
          {code(plan.error) === "check_upload" && (
            <Button onClick={() => setTransfer(true)}>{t.verifyUpload}</Button>
          )}
          <div className="bs">
            {repo && (
              <Button disabled={plan.busy} onClick={() => setStep("open")}>
                {t.nextOpen}
              </Button>
            )}
            {publish && name && (
              <Button disabled={!scope || plan.busy || login.blocked} onClick={upload}>
                {t.repoReady}
              </Button>
            )}
            <Button
              kind="primary"
              disabled={!scope || plan.busy || (!publish && login.blocked)}
              onClick={() =>
                publish
                  ? setAction({ kind: "publish", taskId: task.taskId, head: oid, public: pub })
                  : upload()
              }
            >
              {publish ? t.plan : t.nextUpload}
            </Button>
          </div>
        </>
      )}
      {scope && action && (
        <Confirm
          scope={scope}
          action={action}
          close={dismiss}
          prepared={prepared}
          done={(r) => {
            finish(r);
            if (r.outcome === "uploaded") {
              target.retry();
              connection.retry();
            }
          }}
        />
      )}
    </Dialog>
  );
}
export function TaskFooter(props: ComponentProps<typeof GitFooter>) {
  const { task, bar } = props;
  const [review, toggleReview] = useState(false);
  const [mode, setMode] = useState<Mode | undefined>(() =>
    !bar && new URLSearchParams(location.search).get("scene") === "prcommit" ? "commit" : undefined,
  );
  return (
    <>
      <GitFooter
        {...props}
        extra={(state, close) => (
          <>
            <div className="sep" />
            <button
              type="button"
              className="mi"
              onClick={() => {
                close();
                setMode(state.dirty ? "commit" : "open");
              }}
            >
              <Icon name="merge" />
              {state.dirty ? t.start : t.open}
            </button>
            <button
              type="button"
              className="mi"
              onClick={() => {
                close();
                setMode("publish");
              }}
            >
              <Icon name="up" />
              {t.publish}
            </button>
            <button
              type="button"
              className="mi"
              onClick={() => {
                close();
                go({ page: "pr", taskId: task.taskId });
              }}
            >
              <Icon name="link" />
              {t.title}
            </button>
            <button
              type="button"
              className="mi"
              onClick={() => {
                close();
                toggleReview(true);
              }}
            >
              <Icon name="ext" />
              关联审查网址
            </button>
          </>
        )}
      />
      {review && <ReviewAddress task={task} close={() => toggleReview(false)} />}
      {mode && <Create task={task} mode={mode} close={() => setMode(undefined)} />}
    </>
  );
}
