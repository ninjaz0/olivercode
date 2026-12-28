import type {
  AppClient,
  GitCommitPlan,
  GitPick,
  GitPushPlan,
  ProjectRepository,
  Task,
} from "@olivercode/contracts";
import { useCallback, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { issue } from "../../composer/model.ts";
import { Button, Icon, Segmented } from "../../kit/basic.tsx";
import { Commit, Transfer } from "./Commit.tsx";
import { useConnection } from "./Connection.tsx";
import { type Choice, required, Scripts } from "./Permissions.tsx";
import { memberDir, RepositoryPicker, useRepositories } from "./Repositories.tsx";
import { clean, Pending, short, useRead, version, Window } from "./shared.tsx";
import { problem, repoText as t } from "./text.ts";

type Mode = "commit" | "push";
type Row = {
  repo: ProjectRepository;
  dir: string;
  commit?: GitCommitPlan;
  target?: Awaited<ReturnType<AppClient["git"]["pushTarget"]>>;
  error?: string;
};
type Job = { ready: boolean; run: () => Promise<undefined | false> };
export function MultiFooter({
  task,
  bar,
  showChanges,
}: {
  task: Task;
  bar: boolean;
  showChanges?: () => void;
}) {
  const repos = useRepositories(task.projectDir, task);
  const [view, show] = useState<Mode | "add">();
  const close = () => show(undefined);

  if (
    !repos.some((r) => r.path) &&
    !(view || (!bar && task.workspace.kind === "copy" && task.workspace.repositories))
  )
    return null;
  return (
    <>
      <div className={bar ? "f" : "oc-git-foot f"}>
        <button type="button" className="f oc-git-branch" onClick={() => show("commit")}>
          <Icon name="branch" size="s" />
          {t.title} · {repos.length}
        </button>
        {!bar && (
          <>
            <span className="sp" />
            {showChanges && (
              <Button size="sm" onClick={showChanges}>
                {t.view}
              </Button>
            )}
            <Button size="sm" onClick={() => show("commit")}>
              {t.deliver}
            </Button>
          </>
        )}
      </div>
      {view === "add" ? (
        <RepositoryPicker projectDir={task.projectDir} task={task} close={close} />
      ) : (
        view && <Multi task={task} repos={repos} mode={view} show={show} close={close} />
      )}
    </>
  );
}
function Multi({
  task,
  repos,
  mode,
  show,
  close,
}: {
  task: Task;
  repos: ProjectRepository[];
  mode: Mode;
  show: (v: Mode | "add") => void;
  close: () => void;
}) {
  const client = useClient();
  const key = JSON.stringify(repos);
  const query = useRead(
    useCallback(async () => {
      const rows: Row[] = [];
      for (const repo of JSON.parse(key) as ProjectRepository[]) {
        const dir = memberDir(task, repo.path);
        const row: Row = { dir, repo };
        try {
          if (mode === "commit")
            row.commit = await client.git.commitPlan({ workDir: dir, taskId: task.taskId });
          else row.target = await client.git.pushTarget({ workDir: dir });
        } catch (e) {
          row.error = problem(e);
        }
        rows.push(row);
      }
      return rows;
    }, [client, key, task, mode]),
  );
  const jobs = useRef(new Map<string, Job>());
  const [busy, pending] = useState(false);
  const [files, review] = useState(false);
  const [single, choose] = useState<string>();
  const [results, report] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const execute = async () => {
    if (busy) return;
    const list = [...jobs.current.entries()];
    if (!list.length || list.some(([, j]) => !j.ready)) {
      setError(t.select);
      return;
    }
    pending(true);
    setError("");
    try {
      let missing = false;
      for (const [dir, job] of list) {
        try {
          if ((await job.run()) === false) missing = true;
        } catch (e) {
          report((old) => ({ ...old, [dir]: problem(e) }));
        }
      }
      if (mode === "push" && !missing) review(true);
    } finally {
      pending(false);
    }
  };
  const reset = () => {
    review(false);
    report({});
    setError("");
    query.retry();
  };
  return (
    <Window
      title={t.grouped}
      width={620}
      close={close}
      error={error}
      busy={busy}
      confirm={mode === "commit" ? t.save : files ? t.upload : t.check}
      disabled={!query.data || query.data.every((r) => results[r.dir] || r.error)}
      onConfirm={() => void execute()}
    >
      <div className="f">
        <Segmented<Mode>
          label={t.deliver}
          value={mode}
          options={[
            { value: "commit", label: t.save },
            { value: "push", label: t.send },
          ]}
          onChange={(v) => {
            if (!busy) {
              reset();
              show(v);
            }
          }}
        />
        <span className="sp" />
        {task.workspace.kind === "copy" && (
          <Button disabled={busy} onClick={() => show("add")}>
            {t.add}
          </Button>
        )}
        <Button disabled={busy} onClick={reset}>
          {t.retry}
        </Button>
      </div>
      {!query.data ? (
        <Pending {...query} />
      ) : (
        <div className="gp oc-multi">
          {query.data.map((row) => (
            <Item
              key={row.commit?.planId ?? row.target?.planId ?? row.dir}
              row={row}
              message={task.title}
              busy={busy}
              result={results[row.dir]}
              done={(value) => report((old) => ({ ...old, [row.dir]: value }))}
              review={files}
              single={() => choose(row.dir)}
              jobs={jobs.current}
            />
          ))}
        </div>
      )}
      {task.workspace.kind === "copy" && <RemoveLayout task={task} close={close} />}
      {single &&
        (mode === "commit" ? (
          <Commit
            task={{ ...task, workDir: single }}
            upload={false}
            onCommitted={(oid) => {
              report((old) => ({ ...old, [single]: `${t.finished} · ${short(oid)}` }));
              choose(undefined);
            }}
            close={() => choose(undefined)}
          />
        ) : (
          <Transfer
            workDir={single}
            close={() => {
              choose(undefined);
              reset();
            }}
          />
        ))}
    </Window>
  );
}
function Item({
  row,
  message,
  busy,
  result,
  done,
  review,
  single,
  jobs,
}: {
  row: Row;
  message: string;
  busy: boolean;
  result?: string;
  done: (value: string) => void;
  review: boolean;
  single: () => void;
  jobs: Map<string, Job>;
}) {
  const { git } = useClient();
  const { commit, target, dir: workDir } = row;
  const [checked, set] = useState(true);
  const [push, plan] = useState<GitPushPlan>();
  const connection = useConnection(target?.url ?? "", busy);
  const [choice, select] = useState<Choice>();
  const [text, write] = useState(message);
  const [picks, pick] = useState<GitPick[]>(
    () =>
      commit?.files
        .filter((f) => f.origin === "task" && !(f.picked && f.working))
        .map((f) => ({ path: f.path, version: f.picked && !f.keepEndings ? "picked" : "whole" })) ??
      [],
  );
  const hooks = commit?.hooks ?? push?.hooks;
  const special = !!(
    target?.unconfirmed ||
    commit?.signing ||
    commit?.files.some((f) => f.filter || (f.picked && f.working))
  );
  const [name, author] = useState(commit?.author?.name ?? "");
  const [email, mail] = useState(commit?.author?.email ?? "");
  const enabled = !result && !row.error && !special && (!commit || !!commit.files.length);
  const job: Job = {
    ready:
      !required(hooks, choice) &&
      (commit
        ? !!picks.length && !!text.trim() && !!name.trim() && !!email.trim()
        : !connection.blocked && (!review || !!push)),
    async run() {
      const actionId = crypto.randomUUID();
      if (commit) {
        const res = await git.commit({
          workDir,
          ...version(commit),
          picks,
          message: text,
          actionId,
          hookChoice: choice,
          author: commit.author && !commit.savedAuthor ? undefined : { name, email },
        });
        done(
          res.indexState === "check" || res.hookResult === "failed" || res.hookResult === "changed"
            ? t.saved
            : `${t.finished} · ${short(res.committedOid)}`,
        );
      } else if (target) {
        if (review && push) {
          const r = await git.push({ workDir, ...version(push), actionId, hookChoice: choice });
          done(
            r.outcome === "verified" ? t.sent : r.outcome === "unknown" ? t.unknown : t.unchanged,
          );
        } else if (!push) {
          const access = await connection.ask(actionId);
          if (access === null) return false;
          plan(await git.pushPlan({ workDir, ...version(target), actionId, access }));
        }
      }
    },
  };
  const register = (el: HTMLElement | null) => {
    if (el && checked && enabled) jobs.set(workDir, job);
    else jobs.delete(workDir);
  };
  return (
    <section ref={register}>
      <div className="f">
        <label className="f sp">
          <input
            type="checkbox"
            checked={checked && enabled}
            disabled={busy || !enabled || (review && !push)}
            onChange={(e) => set(e.target.checked)}
          />
          <b>{clean(row.repo.path || t.original)}</b>{" "}
          <span className="m k2">{clean(commit?.branch ?? target?.branch ?? "")}</span>
        </label>
        {!result && (
          <Button size="sm" disabled={busy} onClick={single}>
            {t.single}
          </Button>
        )}
      </div>
      {result || row.error ? (
        <div role="status">{result ?? row.error}</div>
      ) : special ? (
        <p className="am">{t.single}</p>
      ) : commit && !commit.files.length ? (
        <p>{t.noFiles}</p>
      ) : (
        checked && (
          <>
            {commit && (
              <>
                <input
                  className="fld"
                  disabled={busy}
                  value={text}
                  aria-label={t.message}
                  onChange={(e) => write(e.target.value)}
                />
                {!commit.author && (
                  <div className="f">
                    <input
                      className="fld"
                      disabled={busy}
                      placeholder={t.author}
                      value={name}
                      onChange={(e) => author(e.target.value)}
                    />
                    <input
                      className="fld"
                      disabled={busy}
                      placeholder={t.email}
                      value={email}
                      onChange={(e) => mail(e.target.value)}
                    />
                  </div>
                )}
                {commit.files.map((f) => (
                  <label className="f" key={f.path}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={picks.some((p) => p.path === f.path)}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [
                                ...picks,
                                {
                                  path: f.path,
                                  version: f.picked && !f.keepEndings ? "picked" : "whole",
                                },
                              ]
                            : picks.filter((p) => p.path !== f.path),
                        )
                      }
                    />
                    <span className="m">{clean(f.path)}</span>
                  </label>
                ))}
              </>
            )}
            {target && (
              <>
                <p className="m">
                  {clean(target.url)} · {short(target.head)}
                </p>
                {connection.prompt}
                {push?.commits.map((c) => (
                  <div className="m" key={c.oid}>
                    {short(c.oid)} · {clean(c.subject)}
                  </div>
                ))}
              </>
            )}
            <Scripts hooks={hooks} choice={choice} setChoice={select} busy={busy} />
          </>
        )
      )}
    </section>
  );
}

function RemoveLayout({ task, close }: { task: Task; close: () => void }) {
  const { git, engine } = useClient();
  const { workDir, taskId } = task;
  const result = useRead(
    useCallback(
      async () =>
        (await git.preparations({ workDir, copy: false })).candidates.find(
          (p) => p.layout === "remove",
        ),
      [git, workDir],
    ),
  );
  const [confirm, ask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const plan = result.data;
  if (!plan) return null;
  async function remove() {
    if (!plan || busy) return;
    setBusy(true);
    try {
      const r = await git.prepare({
        workDir,
        planId: plan.planId,
        version: plan.version,
        actionId: crypto.randomUUID(),
      });
      if (r.exitCode !== 0) throw new Error("prepare_failed");
      await issue(engine, { type: "remove_copy", taskId });
      close();
    } catch {
      fail(t.removeFailed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button onClick={() => ask(true)}>{t.removeLayout}</Button>
      {confirm && (
        <Window
          title={t.removeLayout}
          close={() => ask(false)}
          busy={busy}
          error={error}
          disabled={!!error}
          confirm={t.runRemove}
          onConfirm={() => void remove()}
        >
          <p className="m">
            {clean(workDir)} · {plan.shell}
          </p>
          <pre className="oc-layout-command">{plan.command}</pre>
          <p className="am">{t.removeWarning}</p>
        </Window>
      )}
    </>
  );
}
