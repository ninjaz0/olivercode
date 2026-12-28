import type { GitBranch, GitMove, GitStatus, Task } from "@olivercode/contracts";
import { type ReactNode, useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { draftFor } from "../../composer/draft.ts";
import { Button, Icon, Toggle } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { pathKey } from "../settings/operations.ts";
import { Commit, Transfer } from "./Commit.tsx";
import { Modules } from "./Modules.tsx";
import { MultiFooter } from "./Multi.tsx";
import { Permissions } from "./Permissions.tsx";
import { RepositoryPicker } from "./Repositories.tsx";
import { clean, Pending, short, useAction, useRead, useRepo, version, Window } from "./shared.tsx";
import { problem, repoText, gitText as t } from "./text.ts";

type Git = Extract<GitStatus, { kind: "git" }>;
type Close = { close: () => void };
export function Branches({
  workDir,
  choose,
  close,
  localOnly = false,
  remoteOnly = false,
  byName,
}: {
  workDir: string;
  choose: (b: GitBranch) => void;
  localOnly?: boolean;
  remoteOnly?: boolean;
  byName?: (name: string) => void;
} & Close) {
  const { git } = useClient();
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const { data, ...read } = useRead(
    useCallback(
      () => git.branches({ workDir, query, offset: page * 50, limit: 50 }),
      [git, workDir, query, page],
    ),
  );
  return (
    <Window
      title={remoteOnly ? t.online : localOnly ? t.branches : t.selectBase}
      close={close}
      width={440}
    >
      <input
        className="fld"
        aria-label={t.search}
        placeholder={t.search}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPage(0);
        }}
      />
      {byName && query.trim() && (
        <Button size="sm" onClick={() => byName(query.trim())}>
          直接从网上取「{clean(query.trim())}」
        </Button>
      )}
      {!data ? (
        <Pending {...read} />
      ) : (
        <>
          <div className="gp oc-git-files">
            {!data.branches.length && <p className="sr">{t.noHistory}</p>}
            {data.branches
              .filter((b) => !remoteOnly || b.remote)
              .map((b) => (
                <button
                  type="button"
                  className="sr"
                  key={b.ref}
                  disabled={localOnly && (b.remote || b.current || b.occupied)}
                  onClick={() => choose(b)}
                >
                  <Icon name="branch" size="s" />
                  <span className="sp m el" title={clean(b.name)}>
                    {clean(b.name)}
                  </span>
                  <span className="k3 t12">
                    {b.occupied
                      ? t.occupied
                      : b.current
                        ? t.current
                        : b.remote
                          ? t.remote
                          : t.local}
                  </span>
                  <span className="n k3 t12">{short(b.oid)}</span>
                </button>
              ))}
          </div>
          <Pages page={page} setPage={setPage} more={data.more} />
        </>
      )}
    </Window>
  );
}
export function Pages({
  page,
  more,
  setPage,
}: {
  page: number;
  more: boolean;
  setPage: (p: number) => void;
}) {
  return page || more ? (
    <div className="f">
      <Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>
        {t.prev}
      </Button>
      <span className="n">{page + 1}</span>
      <Button size="sm" disabled={!more} onClick={() => setPage(page + 1)}>
        {t.next}
      </Button>
    </div>
  ) : null;
}

function Create({
  workDir,
  close,
  choose,
}: Close & { workDir: string; choose: (move: GitMove) => void }) {
  const [name, setName] = useState("");
  const [switchTo, setSwitch] = useState(true);
  const [from, setFrom] = useState<GitBranch>();
  const [select, setSelect] = useState(false);
  return (
    <Window
      title={t.create}
      close={close}
      width={440}
      confirm={t.confirm}
      disabled={!name.trim()}
      onConfirm={() => choose({ kind: "create", name, from: from?.ref, switchTo })}
    >
      <input
        value={name}
        aria-label={t.branchName}
        className="fld"
        placeholder={t.branchName}
        maxLength={250}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="gp">
        <button type="button" className="sr" onClick={() => setSelect(true)}>
          {t.from}
          <span className="sp" />
          <span className="el m">{from ? clean(from.name) : t.current}</span>
          <Icon name="cr" size="s" />
        </button>
        <div className="sr">
          {t.switchTo}
          <span className="sp" />
          <Toggle label={t.switchTo} checked={switchTo} onChange={setSwitch} />
        </div>
      </div>
      {select && (
        <Branches
          workDir={workDir}
          close={() => setSelect(false)}
          choose={(b) => {
            setFrom(b);
            setSelect(false);
          }}
        />
      )}
    </Window>
  );
}
function Move({ workDir, move, close }: Close & { workDir: string; move: GitMove }) {
  const { git } = useClient();
  const target = useRead(
    useCallback(() => git.branchPlan({ workDir, move }), [git, workDir, move]),
  );
  const { data: plan } = target;
  const action = useAction(),
    toast = useToast();
  const [remove, setRemove] = useState(false);
  const moves = move.kind !== "delete" && (move.kind !== "create" || move.switchTo);
  const busy = plan?.affected.some((t) => t.busy);
  const blocked = (moves && (plan?.dirty || busy)) || (!!plan?.unmerged && !remove);
  const apply = () =>
    void action.run(async () => {
      if (!plan) return;
      await git.applyBranch({ workDir, ...version(plan), confirmUnmerged: remove });
      close();
      toast(move.kind === "delete" ? t.deleted : t.switched);
    });
  return (
    <Window
      title={t[move.kind]}
      close={close}
      busy={action.busy}
      error={action.error}
      confirm={action.error ? t.reload : plan ? t[move.kind] : undefined}
      disabled={!action.error && blocked}
      onConfirm={
        action.error
          ? () => {
              action.setError(undefined);
              setRemove(false);
              target.retry();
            }
          : apply
      }
    >
      {!plan ? (
        <Pending {...target} />
      ) : (
        <>
          <div className="path m">
            {clean(plan.root)}
            <div>
              {clean(plan.branch ?? t.detached)} · {short(plan.head)} →{" "}
              {move.kind !== "forward" && clean(move.name)} {short(plan.target)}
            </div>
          </div>
          {move.kind === "forward" && <p>{t.forwardHint}</p>}
          {move.kind === "delete" ? (
            plan.unmerged ? (
              <label className="f rd">
                <input
                  type="checkbox"
                  checked={remove}
                  onChange={(e) => setRemove(e.target.checked)}
                />
                {t.unmerged(plan.unmerged)}
              </label>
            ) : (
              <p>{t.merged}</p>
            )
          ) : moves ? (
            <>
              <p>{plan.affected.length ? t.affected : t.none}</p>
              <div className="gp oc-git-files">
                {plan.affected.map((task) => (
                  <div className="sr" key={task.taskId}>
                    <span className="el sp">{clean(task.title)}</span>
                    {task.busy && <span className="am">{t.busy}</span>}
                  </div>
                ))}
              </div>
              {plan.dirty && <p className="am">{t.dirty}</p>}
            </>
          ) : (
            <p>{t.stay}</p>
          )}
        </>
      )}
    </Window>
  );
}
type View =
  | "modules"
  | "permissions"
  | "commit"
  | "both"
  | "push"
  | "refresh"
  | "switch"
  | "delete"
  | "create"
  | GitMove;
function label(state: Git) {
  return clean(state.branch ?? t.detached) + (state.dirty ? " *" : "");
}
// Forge can add a separate action to the menu without changing local commit semantics.
export function GitFooter({
  task,
  bar = false,
  extra,
  showChanges,
}: {
  task: Task;
  bar?: boolean;
  extra?: (state: Git, close: () => void) => ReactNode;
  showChanges?: () => void;
}) {
  const { workDir } = task;
  const repo = useRepo(workDir, task.state);
  const [attaching, attach] = useState(false);
  const client = useClient();
  const [anchor, setAnchor] = useState<Anchor>();
  const [view, setView] = useState<View | undefined>(() =>
    !bar && new URLSearchParams(location.search).get("scene") === "commit" ? "commit" : undefined,
  );
  const [head, setHead] = useState<string>();
  const toast = useToast();
  const close = () => {
    setView(undefined);
    setHead(undefined);
  };
  const state = repo.data?.kind === "git" ? repo.data : undefined;
  const open = (el: HTMLElement) => setAnchor(anchorOf(el));
  const choose = (v: View) => {
    setAnchor(undefined);
    setView(v);
  };
  async function another(branch?: string) {
    setAnchor(undefined);
    const draft = draftFor(client);
    await draft.ready;
    const dir = task.projectDir;
    draft.patch({
      place: branch ? "copy" : "folder",
      placeDir: dir,
      existingCopy: undefined,
      multi: undefined,
      localStart: dir,
      base: branch ? { dir, branch } : undefined,
    });
    draft.requestFocus(true);
    go({ page: "new", projectDir: dir });
  }
  const parent = repo.data?.kind === "needs_root" ? repo.data.root : undefined;
  async function selectRoot() {
    try {
      const { path } = await client.shell.pickFolder({});
      if (!path) return;
      if (!parent || pathKey(path) !== pathKey(parent)) {
        toast(`请选择上层仓库 ${clean(parent ?? "")}`);
        return;
      }
      go({ page: "new", projectDir: path });
    } catch {
      toast(t.chooseFolder);
    }
  }
  if (
    !view &&
    !task.folderMissing &&
    (repo.data?.kind === "folder" ||
      (task.workspace.kind === "copy" && task.workspace.repositories?.length))
  )
    return <MultiFooter task={task} bar={bar} showChanges={showChanges} />;
  if (!view && !state) {
    if (bar || task.folderMissing || task.state === "queued") return null;
    const reason =
      repo.data?.kind === "needs_root" ? `${t.needRoot} · ${clean(repo.data.root)}` : repo.error;
    return reason ? (
      <div className="oc-git-foot f">
        <span className="t12 k2" title={reason}>
          {reason}
        </span>
        {parent && (
          <Button size="sm" onClick={() => void selectRoot()}>
            选择上层仓库
          </Button>
        )}
        <Button size="sm" onClick={repo.retry}>
          {t.retry}
        </Button>
      </div>
    ) : null;
  }
  const branch = state && (
    <button
      type="button"
      className={bar ? "g oc-git-bar" : "f oc-git-branch"}
      title={label(state) + (state.dirty ? ` · ${t.pending}` : "")}
      aria-expanded={!!anchor}
      onClick={(e) => open(e.currentTarget)}
    >
      <Icon name="branch" size="s" />
      <span className="el m">{label(state)}</span>
      {!!state.ahead && <span className="n">↑{state.ahead}</span>}
      {!!state.behind && <span className="n">↓{state.behind}</span>}
    </button>
  );
  return (
    <>
      {bar ? (
        branch
      ) : (
        <div className="f oc-git-foot">
          {branch}
          <MultiFooter task={task} bar={false} />
          <span className="sp" />
          {showChanges && (
            <Button size="sm" onClick={showChanges}>
              {t.details}
            </Button>
          )}
          <Button size="sm" aria-expanded={!!anchor} onClick={(e) => open(e.currentTarget)}>
            {state?.readOnly ? t.readOnly : t.commit}
            <Icon name="cd" size="xs" />
          </Button>
        </div>
      )}
      {attaching && (
        <RepositoryPicker projectDir={task.projectDir} task={task} close={() => attach(false)} />
      )}
      {state && anchor && (
        <Popover
          label={t.branches}
          width={264}
          align={bar ? "start" : "end"}
          anchor={anchor}
          onClose={() => setAnchor(undefined)}
        >
          <div className="oc-git-summary">
            <b className="m">{label(state)}</b>
            <div className="k2 t12">
              {state.upstream
                ? `${clean(state.upstream)} · ${t.diff(state.ahead ?? 0, state.behind ?? 0)}`
                : (short(state.head) ?? t.noHistory)}
            </div>
            <div className="t12 k3">
              {state.refreshedAt
                ? `${t.last} ${new Date(state.refreshedAt).toLocaleTimeString()}`
                : t.cached}
            </div>
          </div>
          {task.workspace.kind === "copy" && (
            <button
              type="button"
              className="mi"
              onClick={() => {
                setAnchor(undefined);
                attach(true);
              }}
            >
              <Icon name="plus" />
              {repoText.add}
            </button>
          )}
          {state.autoSkipped && (
            <div className="oc-git-summary t12 am">
              {t.autoSkip} · {problem({ code: state.autoSkipped })}
            </div>
          )}
          {state.lastCommit && (
            <div className="oc-git-summary t12">
              {state.lastCommit.outcome === "saved" ? t.lastSaved : t.lastCheck} ·{" "}
              {short(state.lastCommit.head)}
            </div>
          )}
          {state.lastUpload && (
            <div
              className="oc-git-summary t12"
              title={new Date(state.lastUpload.at).toLocaleString()}
            >
              {state.lastUpload.outcome === "verified"
                ? t.lastVerified
                : state.lastUpload.outcome === "unchanged"
                  ? t.lastUnchanged
                  : t.lastUncertain}{" "}
              · {clean(state.lastUpload.branch)} · {short(state.lastUpload.head)}
            </div>
          )}
          {state.readOnly ? (
            <p className="oc-git-summary am">{problem({ code: state.readOnly })}</p>
          ) : (
            (
              [
                "commit",
                "both",
                "push",
                "refresh",
                "forward",
                "switch",
                "create",
                "delete",
              ] as const
            ).map((key, i) => (
              <div key={key}>
                {(i === 3 || i === 5) && <div className="sep" />}
                <button
                  type="button"
                  className="mi"
                  onClick={() => choose(key === "forward" ? { kind: "forward" } : key)}
                >
                  <Icon name={i === 0 ? "check" : i <= 2 ? "up" : i <= 4 ? "reload" : "branch"} />
                  {key === "push" && state.lastUpload?.outcome === "unknown"
                    ? t.verifyUpload
                    : t[key]}
                </button>
              </div>
            ))
          )}
          {state.readOnly === "submodules" && (
            <button type="button" className="mi" onClick={() => choose("modules")}>
              下载附属仓库
            </button>
          )}
          <div className="sep" />
          {state.branch && !state.readOnly && (
            <button type="button" className="mi" onClick={() => void another(state.branch)}>
              从这个分支再开任务
            </button>
          )}
          <button type="button" className="mi" onClick={() => void another()}>
            在本机原文件夹新建任务
          </button>
          <button
            type="button"
            className="mi"
            onClick={() => {
              setAnchor(undefined);
              navigator.clipboard.writeText(task.projectDir).then(
                () => toast("已复制项目路径"),
                () => toast(clean(task.projectDir)),
              );
            }}
          >
            复制项目文件夹位置
          </button>
          <button type="button" className="mi" onClick={() => choose("permissions")}>
            {t.permissions}
          </button>
          {extra?.(state, () => setAnchor(undefined))}
        </Popover>
      )}
      {view === "modules" && <Modules workDir={workDir} close={close} />}
      {view === "permissions" && <Permissions close={close} />}
      {(view === "commit" || view === "both") && (
        <Commit
          task={task}
          upload={view === "both"}
          close={close}
          onCommitted={(oid) => {
            if (view === "both") {
              setHead(oid);
              setView("push");
            } else {
              toast(`${t.saved} · ${short(oid)}`);
              close();
            }
          }}
        />
      )}
      {(view === "refresh" || view === "push") && (
        <Transfer
          workDir={workDir}
          refresh={view === "refresh"}
          expectedHead={head}
          close={close}
        />
      )}
      {view === "create" && <Create workDir={workDir} close={close} choose={choose} />}
      {(view === "switch" || view === "delete") && (
        <Branches
          workDir={workDir}
          localOnly
          close={close}
          choose={(b) => choose({ kind: view, name: b.name })}
        />
      )}
      {typeof view === "object" && <Move workDir={workDir} move={view} close={close} />}
    </>
  );
}
