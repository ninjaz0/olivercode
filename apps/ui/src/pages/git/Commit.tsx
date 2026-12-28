import type {
  AppClient,
  GitCommitPlan,
  GitPick,
  GitPushPlan,
  GitReceipt,
  Task,
} from "@olivercode/contracts";
import { useCallback, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { DiffView } from "../../diff/DiffView.tsx";
import { Check, FileName, Tag } from "../../diff/shared.tsx";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Write } from "../pr/Draft.tsx";
import { useConnection } from "./Connection.tsx";
import { type Choice, required, Scripts } from "./Permissions.tsx";
import { clean, Pending, short, useAction, useRead, version, Window } from "./shared.tsx";
import { gitText as t } from "./text.ts";

type Close = { close: () => void };
type Plan = GitCommitPlan;
const drafts = new WeakMap<AppClient, Map<string, string>>();
function Preview({
  workDir,
  plan,
  pick,
  close,
}: Close & { workDir: string; plan: Plan; pick: GitPick }) {
  const { git } = useClient();
  const read = useRead(
    useCallback(
      () => git.commitFile({ workDir, ...version(plan), pick }),
      [git, workDir, plan, pick],
    ),
  );
  return (
    <Window title={clean(pick.path)} width={760} close={close}>
      <p>{t[pick.version]}</p>
      {pick.version === "whole" && plan.files.find((f) => f.path === pick.path)?.keepEndings && (
        <p>{pick.useDiskEndings ? t.diskEol : t.keepEol}</p>
      )}
      {!read.data ? (
        <Pending {...read} />
      ) : read.data.change.binary ? (
        <p>{t.binary}</p>
      ) : (
        <DiffView
          path={pick.path}
          layout="unified"
          before={read.data.before}
          after={read.data.after}
          wrap
        />
      )}
    </Window>
  );
}
type CommitProps = Close & { task: Task; upload: boolean; onCommitted: (oid: string) => void };
export function Commit(props: CommitProps) {
  const {
    task: { workDir, taskId },
    close,
  } = props;
  const { git } = useClient();
  const plan = useRead(
    useCallback(() => git.commitPlan({ workDir, taskId }), [git, workDir, taskId]),
  );
  return plan.data ? (
    <ChooseFiles key={plan.data.planId} {...props} plan={plan.data} reload={plan.retry} />
  ) : (
    <Window title={props.upload ? t.both : t.commit} close={close}>
      <Pending {...plan} />
    </Window>
  );
}
type Selection = GitPick["version"] | "";
// A staged file with no later edits can still have a whole-file line ending
// change. Use the same conversion path for its preview and its submission.
function singleVersion(file: Plan["files"][number]): GitPick["version"] {
  return file.picked && !file.keepEndings ? "picked" : "whole";
}
function ChooseFiles({
  task,
  plan,
  reload,
  upload,
  onCommitted,
  close,
}: CommitProps & { plan: Plan; reload: () => void }) {
  const client = useClient();
  const { workDir, taskId } = task;
  const { run, busy, error, stop, message: progress } = useAction();
  const [choice, setChoice] = useState<Choice>();
  const [useLfs, setLfs] = useState(false);
  const [sign, setSign] = useState(false);
  const [draft] = useState(() => {
    const cache = drafts.get(client) ?? new Map<string, string>();
    drafts.set(client, cache);
    return { cache, key: JSON.stringify([workDir, taskId]) };
  });
  const [message, setMessage] = useState(draft.cache.get(draft.key) ?? task.title);
  const toast = useToast();
  const [name, setName] = useState(plan.author?.name ?? "");
  const [email, setEmail] = useState(plan.author?.email ?? "");
  const [selected, setSelected] = useState(
    () =>
      new Map<string, Selection>(
        plan.files
          .filter((f) => f.origin === "task" && !(f.picked && f.working))
          .map((f) => [f.path, singleVersion(f)]),
      ),
  );
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(60);
  const [preview, setPreview] = useState<GitPick>();
  const [receipt, setReceipt] = useState<Awaited<ReturnType<AppClient["git"]["commit"]>>>();
  const [newEol, setEol] = useState(new Set<string>());
  const choose = (path: string, version: GitPick["version"]): GitPick => ({
    path,
    version,
    useDiskEndings: (version === "whole" && newEol.has(path)) || undefined,
  });
  const picks: GitPick[] = [];
  for (const [path, version] of selected) if (version) picks.push(choose(path, version));
  const title = upload ? t.both : t.commit;
  const author = { name: name.trim(), email: email.trim() };
  const lfs = plan.files.some(
    (f) => f.filter === "lfs" && selected.get(f.path) === "whole" && f.kind !== "deleted",
  );
  const blocked =
    (lfs && (!plan.lfs || !useLfs)) ||
    required(plan.hooks, choice) ||
    (plan.signing && !sign) ||
    !picks.length ||
    picks.length !== selected.size ||
    !message.trim() ||
    !author.name ||
    !author.email ||
    !!error;
  const submit = () =>
    void run(async (actionId) => {
      const result = await client.git.commit({
        actionId,
        hookChoice: choice,
        sign,
        useLfs,
        workDir,
        ...version(plan),
        picks,
        message,
        author: plan.author && !plan.savedAuthor ? undefined : author,
      });
      if (result.authorSaveFailed) toast(t.authorUnsaved);
      draft.cache.delete(draft.key);
      if (result.hookResult === "skipped")
        toast(`${t.skipped} · ${plan.hooks?.map((h) => h.name).join("、")}`);
      if (
        result.indexState === "check" ||
        result.hookResult === "changed" ||
        result.hookResult === "failed"
      )
        setReceipt(result);
      else onCommitted(result.committedOid);
    });
  if (receipt)
    return (
      <Window title={t.saved} close={close}>
        <p>
          {receipt.indexState === "check"
            ? t.check
            : receipt.hookResult === "changed"
              ? t.postChanged
              : t.postFailed}
        </p>
        <div className="path m">
          {short(receipt.committedOid)}
          {receipt.checkPaths.map((path) => (
            <div key={path}>{clean(path)}</div>
          ))}
        </div>
      </Window>
    );
  let count = 0;
  return (
    <Window
      title={title}
      close={close}
      busy={busy}
      stop={stop}
      info={progress}
      disabled={!error && blocked}
      confirm={error ? t.reload : plan.files.length ? title : undefined}
      onConfirm={error ? reload : submit}
      error={error}
    >
      <p className="t12">
        {upload ? t.bothHint : t.localHint} · <span className="m">{clean(plan.root)}</span>
      </p>
      {plan.files.length ? (
        <>
          <textarea
            className="fld"
            rows={3}
            value={message}
            maxLength={16384}
            disabled={busy}
            aria-label={t.message}
            placeholder={t.message}
            onChange={(e) => {
              setMessage(e.target.value);
              draft.cache.set(draft.key, e.target.value);
            }}
          />
          <div className="f t12 k2">
            <span className="n">{t.nFiles(selected.size)}</span>
            <Write
              task={task}
              disabled={busy || picks.length !== selected.size}
              items={picks.map((p) => ({
                path: p.path,
                kind: plan.files.find((f) => f.path === p.path)?.kind,
              }))}
              apply={(value) => {
                setMessage(value);
                draft.cache.set(draft.key, value);
              }}
            />
            <span className="sp" />
            <Icon name="branch" size="s" />
            <span className="m el">{clean(plan.branch ?? t.detached)}</span>
          </div>
          <div className="gp oc-git-files" ref={list}>
            {(["task", "previous", "unknown"] as const).map((group) => {
              const all = plan.files.filter((f) => f.origin === group);
              const start = count;
              count += all.length;
              if (!all.length || start >= shown) return null;
              return (
                <div key={group}>
                  <div className="oc-git-group k2 t12">
                    {t[group]} · {all.length}
                  </div>
                  {all.slice(0, shown - start).map((file) => {
                    const { path, picked, working } = file;
                    const partial = picked && working,
                      chosen = selected.has(path),
                      value = selected.get(path);
                    const fallback = partial ? "" : singleVersion(file);
                    const show = (version: GitPick["version"]) => setPreview(choose(path, version));
                    return (
                      <div className="oc-git-row" key={path}>
                        <div className="f">
                          <Check
                            checked={chosen}
                            disabled={busy}
                            label={clean(path)}
                            onChange={() => {
                              const next = new Map(selected);
                              if (chosen) next.delete(path);
                              else next.set(path, fallback);
                              setSelected(next);
                              if (!chosen && partial)
                                requestAnimationFrame(() =>
                                  list.current
                                    ?.querySelector<HTMLSelectElement>("select:invalid")
                                    ?.focus(),
                                );
                            }}
                          >
                            <Tag kind={file.kind} />
                            <FileName file={file} cwd={plan.root} />
                            <span className="sp" />
                            {partial && <span className="t12 am">{t.partial}</span>}
                          </Check>
                          {!partial && (
                            <IconButton
                              label={t.details}
                              size="sm"
                              icon="eye"
                              onClick={() => show(singleVersion(file))}
                            />
                          )}
                        </div>
                        {file.filter && (
                          <div className="am t12">
                            {file.filter === "lfs"
                              ? plan.lfs
                                ? t.lfs
                                : t.noLfs
                              : `${t.filter} · ${clean(file.filter)}`}
                          </div>
                        )}
                        {file.keepEndings && (!partial || value === "whole") && (
                          <div className="oc-git-partial">
                            <span className="t12">
                              {t.keepEol} · {file.keepEndings}
                            </span>
                            <Check
                              disabled={busy}
                              checked={newEol.has(path)}
                              onChange={() => {
                                const next = new Set(newEol);
                                if (!next.delete(path)) next.add(path);
                                setEol(next);
                              }}
                            >
                              {t.diskEol}
                            </Check>
                          </div>
                        )}
                        {partial && (
                          <div className="f oc-git-partial">
                            {chosen && (
                              <select
                                className="fld sm"
                                required
                                aria-label={t.version}
                                value={value}
                                disabled={busy}
                                onChange={(e) =>
                                  setSelected(
                                    new Map(selected).set(path, e.target.value as Selection),
                                  )
                                }
                              >
                                <option value="">{t.choose}</option>
                                <option value="picked">{t.picked}</option>
                                <option value="whole">{t.whole}</option>
                              </select>
                            )}
                            {(["picked", "whole"] as const).map((v) => (
                              <Button size="sm" key={v} onClick={() => show(v)}>
                                <Icon name="eye" size="xs" />
                                {t[v]}
                              </Button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {plan.files.length > shown && (
              <Button onClick={() => setShown(shown + 60)}>{t.more}</Button>
            )}
          </div>
          {plan.author && !plan.savedAuthor ? (
            <p className="t12">
              {t.authorLabel} · {clean(plan.author.name)} &lt;{clean(plan.author.email)}&gt;
            </p>
          ) : (
            <>
              <p className="t12">{t.needAuthor}</p>
              <div className="f">
                <input
                  className="fld"
                  disabled={busy}
                  value={name}
                  placeholder={t.author}
                  aria-label={t.author}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                />
                <input
                  className="fld"
                  type="email"
                  disabled={busy}
                  value={email}
                  placeholder={t.email}
                  aria-label={t.email}
                  maxLength={320}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </>
          )}
          {lfs && plan.lfs && (
            <Check disabled={busy} checked={useLfs} onChange={() => setLfs(!useLfs)}>
              {t.runLfs} · {clean(plan.lfs)}
            </Check>
          )}
          <Scripts hooks={plan.hooks} choice={choice} setChoice={setChoice} busy={busy} />
          {plan.signing && (
            <Check checked={sign} disabled={busy} onChange={() => setSign(!sign)}>
              {t.sign}
            </Check>
          )}
          {preview && (
            <Preview
              workDir={workDir}
              plan={plan}
              pick={preview}
              close={() => setPreview(undefined)}
            />
          )}
        </>
      ) : (
        <p>{t.empty}</p>
      )}
    </Window>
  );
}
export function Transfer({
  workDir,
  expectedHead,
  refresh = false,
  close,
}: Close & { workDir: string; expectedHead?: string; refresh?: boolean }) {
  const { git } = useClient();
  const target = useRead<
    Awaited<ReturnType<AppClient["git"]["refreshPlan"]>> & {
      unconfirmed?: GitReceipt;
      source?: string;
    }
  >(
    useCallback(
      async () =>
        refresh ? git.refreshPlan({ workDir }) : git.pushTarget({ workDir, expectedHead }),
      [git, workDir, refresh, expectedHead],
    ),
  );
  const [plan, setPlan] = useState<GitPushPlan>();
  const [choice, setChoice] = useState<Choice>();
  const [result, setResult] = useState<string>();
  const toast = useToast();
  const action = useAction();
  const info = target.data;
  const connection = useConnection(info?.url ?? "", action.busy);
  const title = refresh ? t.refresh : info?.unconfirmed ? t.verifyUpload : t.pushTitle;
  const submit = () =>
    void action.run(async (actionId) => {
      if (!info) return;
      const access = plan ? undefined : await connection.ask(actionId);
      if (access === null) return;
      if (info.unconfirmed) {
        const receipt = await git.checkUpload({ workDir, actionId, ...version(info), access });
        setResult(
          receipt.outcome === "verified"
            ? t.verified
            : receipt.outcome === "unchanged"
              ? t.unchanged
              : t.uncertain,
        );
      } else if (refresh) {
        await git.refresh({ workDir, actionId, ...version(info), access });
        toast(t.refreshed);
        close();
      } else if (!plan) {
        setPlan(await git.pushPlan({ workDir, actionId, ...version(info), access }));
      } else {
        const receipt = await git.push({ workDir, actionId, ...version(plan), hookChoice: choice });
        setResult(receipt.outcome === "unknown" ? t.uncertain : t[receipt.outcome]);
      }
    });
  return (
    <Window
      title={title}
      close={close}
      busy={action.busy}
      disabled={!action.error && (connection.blocked || !!required(plan?.hooks, choice))}
      stop={action.stop}
      info={action.message}
      error={action.error}
      confirm={
        action.error
          ? t.reload
          : !info || result
            ? undefined
            : info.unconfirmed
              ? t.verifyUpload
              : refresh
                ? t.refresh
                : plan
                  ? t.upload
                  : t.checkTarget
      }
      onConfirm={
        action.error
          ? () => {
              connection.reset();
              setChoice(undefined);
              setPlan(undefined);
              action.setError(undefined);
              target.retry();
            }
          : submit
      }
    >
      {connection.prompt}
      {expectedHead && (
        <p className="gr">
          {t.saved} · {short(expectedHead)}
        </p>
      )}
      {!info ? (
        <Pending {...target} />
      ) : (
        <>
          <div className="path m">
            {clean(info.url)}
            <div className="f">
              <Icon name="branch" size="s" />
              {"source" in info && typeof info.source === "string" && <>{clean(info.source)} → </>}
              {clean(info.remote)}/{clean(info.branch)}
            </div>
          </div>
          {result ? (
            <p role="status">
              {result}
              {choice === "skip" && ` · ${t.skipped} ${plan?.hooks?.map((h) => h.name).join("、")}`}
            </p>
          ) : plan ? (
            <>
              <p>
                {t.commits(plan.commits.length)} ·{" "}
                {plan.previous ? short(plan.previous) : t.newBranch} → {short(plan.head)}
              </p>
              <div className="gp oc-git-files">
                {plan.commits.map((c) => (
                  <div className="sr" key={c.oid}>
                    <span className="sp">
                      <b>{clean(c.subject)}</b>
                      <small>
                        {short(c.oid)} · {clean(c.author)}
                      </small>
                    </span>
                    <span className={c.identity === "mine" ? "k2" : "am"}>
                      {c.identity === "unknown" ? t.unsure : t[c.identity]}
                    </span>
                  </div>
                ))}
              </div>
              <Scripts
                hooks={plan.hooks}
                choice={choice}
                setChoice={setChoice}
                busy={action.busy}
              />
              <p className="t12">{t.pushHint}</p>
            </>
          ) : (
            <p>
              {info.unconfirmed
                ? `${t.verifyHint} · ${short(info.unconfirmed.head)}`
                : refresh
                  ? t.refreshHint
                  : t.connect}
            </p>
          )}
        </>
      )}
    </Window>
  );
}
