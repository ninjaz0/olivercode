import type { Change, GitSource, Task, Turn } from "@olivercode/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { isBusy } from "../app/status.ts";
import { useApp, useStore } from "../app/store.ts";
import { DiffView, Pager } from "../diff/DiffView.tsx";
import { cellId, visiblePath } from "../diff/display.ts";
import { Editor, Notes, type SendNotes, useReview } from "../diff/notes.tsx";
import { nameMatches, queries, useResource } from "../diff/queries.ts";
import { RecoveryBanner, RedoDialog, UndoDialog, useRestoreStatus } from "../diff/Restore.tsx";
import { canSelect, skips } from "../diff/restore.ts";
import { Check, FileName, Skipped, Tag } from "../diff/shared.tsx";
import { text } from "../diff/text.ts";
import { Button, Empty, Icon, IconButton, LineCount, Segmented, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, Popover } from "../kit/overlay.tsx";
import { Compare, History } from "../pages/git/History.tsx";
import { memberDir, RepositoryPicker, useRepositories } from "../pages/git/Repositories.tsx";
import { useRepo } from "../pages/git/shared.tsx";
import { gitText as g, problem, repoText as rt } from "../pages/git/text.ts";
import { displayPath, pathKey } from "../pages/task/path.ts";
import "./ChangesPanel.css";

export type { LineNote, SendNotes } from "../diff/notes.tsx";
export {
  RecoveryBanner,
  RedoButton,
  RedoDialog,
  type RestoreDialogProps,
  UndoDialog,
  type UndoDialogProps,
  useRestoreStatus,
} from "../diff/Restore.tsx";

export interface ChangesPanelProps {
  task: Task;
  path?: string;
  turnId?: string;
  onNotes?: SendNotes;
}
type Scope = "turn" | "task" | GitSource;
type Layout = "unified" | "split";
type Dialog = { type: "undo"; path?: string } | { type: "redo" };
type Review = ReturnType<typeof useReview>;
type Queries = ReturnType<typeof queries>;

function Problem({ retry, message }: { retry: () => void; message: string }) {
  return (
    <div className="oc-reading" role="alert">
      {message}{" "}
      <Button size="sm" onClick={retry}>
        {text.retry}
      </Button>
    </div>
  );
}
function Squares({ additions = 0, deletions = 0 }: Change) {
  const total = additions + deletions;
  if (!total) return null;
  const count = Math.min(5, total < 4 ? total : 5);
  const green = Math.max(
    additions ? 1 : 0,
    Math.min(deletions ? count - 1 : count, Math.round((additions / total) * count)),
  );
  return (
    <span className="sq" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <b key={i} className={i < green ? "a" : i < count ? "d" : undefined} />
      ))}
    </span>
  );
}
function Body({
  taskId,
  turnId,
  scope,
  change,
  api,
  review,
  layout,
  ignoreWhitespace,
  search,
}: {
  taskId: string;
  turnId: string;
  scope: Scope;
  change: Change;
  api: Queries;
  review: Review;
  layout: Layout;
  ignoreWhitespace: boolean;
  search: string;
}) {
  const { settings } = useSettings();
  const { path } = change;
  const read = useCallback(() => api.file(path), [api, path]);
  const { data, retry, error } = useResource(
    change.binary || change.kind === "renamed" ? null : read,
  );
  if (change.kind === "renamed") return <Empty>{text.renamed}</Empty>;
  if (change.binary || data?.change.binary) return <Empty>{text.binary}</Empty>;
  if (data === null)
    return (
      <Problem
        message={typeof scope === "object" ? problem(error) : text.cannotReadFile}
        retry={retry}
      />
    );
  if (!data)
    return (
      <div role="status" className="oc-reading">
        <Spinner />
        {text.loading}
      </div>
    );
  const { before, after } = data;
  if (before === after && change.beforeMode !== change.afterMode) return <Empty>{text.mode}</Empty>;
  const draft = review.active;
  return (
    <DiffView
      path={path}
      before={before}
      after={after}
      layout={layout}
      ignoreWhitespace={ignoreWhitespace}
      colorblind={settings.diff.colors === "colorblind"}
      wrap={settings.wrapCode || layout === "split"}
      search={nameMatches(change, search) ? "" : search}
      onComment={
        typeof scope === "object"
          ? undefined
          : (line) =>
              review.start({
                taskId,
                turnId,
                scope,
                path,
                number: line.number,
                side: line.side,
                lineText: line.text,
              })
      }
      comment={
        draft?.path === path
          ? {
              side: draft.side,
              number: draft.number,
              editor: (
                <Editor
                  key={cellId(draft)}
                  draft={draft}
                  changed={review.changed}
                  close={review.close}
                />
              ),
            }
          : undefined
      }
    />
  );
}

function ScopeMenu({
  git,
  history,
  scope,
  setScope,
  ignore,
  setIgnore,
}: {
  scope: Scope;
  git: boolean;
  history: () => void;
  setScope: (v: Scope) => void;
  ignore: boolean;
  setIgnore: (v: boolean) => void;
}) {
  const [anchor, setAnchor] = useState<Anchor>();
  return (
    <>
      <button
        type="button"
        className="pl g"
        aria-expanded={!!anchor}
        aria-haspopup="dialog"
        onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
      >
        {typeof scope === "object"
          ? scope.kind === "commit"
            ? g.single
            : g[scope.kind]
          : text[scope]}
        <Icon name="cd" size="xs" />
      </button>
      {anchor && (
        <Popover
          label={text.scope}
          width={206}
          anchor={anchor}
          onClose={() => setAnchor(undefined)}
        >
          {(["turn", "task"] as const).map((s) => (
            <button
              key={s}
              type="button"
              className="mi"
              aria-pressed={s === scope}
              onClick={() => {
                setScope(s);
                setAnchor(undefined);
              }}
            >
              {text[s]}
              <span className="sp" />
              {s === scope && <Icon name="check" size="s" />}
            </button>
          ))}
          {git &&
            (["working", "main", "commit"] as const).map((s) => (
              <button
                type="button"
                className="mi"
                key={s}
                aria-pressed={typeof scope === "object" && scope.kind === s}
                onClick={() => {
                  setAnchor(undefined);
                  if (s === "commit") history();
                  else setScope(s === "main" ? { kind: s, includeWorking: true } : { kind: s });
                }}
              >
                {s === "commit" ? g.single : g[s]}
                <span className="sp" />
                {typeof scope === "object" && scope.kind === s && <Icon name="check" size="s" />}
              </button>
            ))}
          <div className="sep" />
          <button
            type="button"
            className="mi"
            role="switch"
            aria-checked={ignore}
            onClick={() => setIgnore(!ignore)}
          >
            {text.ignoreWhitespace}
            <span className="sp" />
            <span className="sw" />
          </button>
        </Popover>
      )}
    </>
  );
}

const perPage = 12;
function Panel({
  task,
  turnId = task.turnId,
  path,
  onNotes,
  turn,
}: ChangesPanelProps & { turn?: Turn }) {
  const { taskId, projectDir } = task;
  const { engine, git } = useClient();
  const repos = useRepositories(task.projectDir, task);
  const [filter, setFilter] = useState("*");
  const [attach, showAttach] = useState(false);
  const grouped = repos.some((r) => r.path);
  const selected = repos.find((r) => r.path === filter);
  const gitDir = selected ? memberDir(task, selected.path) : task.workDir;
  const statusGit = useRepo(gitDir, task.state);
  const repo = statusGit.data?.kind === "git" ? statusGit.data : undefined;
  const [history, setHistory] = useState(false);
  const { settings } = useSettings();
  const [scope, setScope] = useState<Scope>("turn");
  const [layout, setLayout] = useState<Layout>();
  const [ignore, setIgnore] = useState<boolean>();
  const [dialog, setDialog] = useState<Dialog>();
  const [search, setSearch] = useState<string>();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(new Map<string, boolean>());
  const [page, setPage] = useState(0);
  const [target, setTarget] = useState(path);
  const listRef = useRef<HTMLDivElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const source = typeof scope === "object" ? scope : undefined;
  const whole = scope !== "turn";
  function choose(value: Scope) {
    setScope(value);
    setPage(0);
    setTarget(undefined);
    setSearchOpen(new Map());
    setHistory(false);
    listRef.current?.scrollTo(0, 0);
  }
  const review = useReview(engine, JSON.stringify([taskId, turnId, scope]));
  const marks = useReview(engine, JSON.stringify([taskId, "seen", whole ? null : turnId]));
  const version = (c: Change) => c.fingerprint ?? JSON.stringify([turnId, c]);
  const checkedVersion = (c: Change) => marks.seen.get(c.path) === version(c);
  const status = useRestoreStatus(projectDir);
  const blocked = isBusy(task) || task.folderMissing || status.blocked;
  const api = useMemo(
    () =>
      queries(
        engine,
        taskId,
        turnId,
        whole,
        source ? { api: git, workDir: gitDir, source } : undefined,
      ),
    [engine, taskId, turnId, whole, git, gitDir, source],
  );
  const result = useResource(api.list, source ? repo?.checkedAt : undefined);
  const changes = result.data?.changes;
  const preview = useResource(
    !whole && !blocked && changes?.length ? api.preview : null,
    turn?.undonePaths ?? status.state?.receipt?.commandId,
  );
  const find = useCallback(
    (signal: AbortSignal) => api.find(changes ?? [], query, signal),
    [api, changes, query],
  );
  const found = useResource(query && changes ? find : null);
  const group = (c: Change) =>
    repos.find((r) => r.path && c.path.startsWith(`${r.path}/`))?.path ?? "";
  const matches = (query ? found.data : changes) ?? [];
  const filtered =
    !source && grouped
      ? matches
          .filter((c) => filter === "*" || group(c) === filter)
          .sort((a, b) => group(a).localeCompare(group(b)))
      : matches;
  const targetKey = target && pathKey(task.workDir, target);
  const targetIndex = targetKey
    ? filtered.findIndex((c) => pathKey(task.workDir, c.path) === targetKey)
    : -1;
  const current =
    targetIndex >= 0
      ? Math.floor(targetIndex / perPage)
      : Math.min(page, Math.max(0, Math.ceil(filtered.length / perPage) - 1));
  const files = filtered.slice(current * perPage, (current + 1) * perPage);
  const undone = new Set(whole ? [] : turn?.undonePaths);
  const active = changes?.filter((c) => !undone.has(c.path)) ?? [];
  const added = active.reduce((sum, c) => sum + (c.additions ?? 0), 0);
  const removed = active.reduce((sum, c) => sum + (c.deletions ?? 0), 0);
  const seen = changes?.filter(checkedVersion).length ?? 0;
  const skipped = skips(result.data?.skipped ?? [], whole ? [] : (turn?.skipped ?? []));
  const layoutValue = layout ?? settings.diff.layout;
  const ignoreValue = ignore ?? settings.diff.ignoreWhitespace;

  useEffect(() => {
    const id = setTimeout(() => setQuery(search?.trim().toLowerCase() ?? ""), search ? 160 : 0);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => {
    setTarget(path);
    setSearch(undefined);
    setQuery("");
    setPage(0);
  }, [path]);
  useEffect(() => {
    if (targetIndex < 0) return;
    const list = listRef.current;
    const file = list?.querySelector<HTMLElement>("[data-target]");
    if (!list || !file) return;
    // Earlier files grow as their worker results arrive. Keep the requested
    // file in view until the initial layout settles or the user takes over.
    const observer = new ResizeObserver(align);
    function stop() {
      observer.disconnect();
    }
    function align() {
      file?.scrollIntoView({ block: "start" });
      if (!list?.querySelector('[role="status"]')) stop();
    }
    for (const section of list.children) observer.observe(section);
    const events = ["wheel", "pointerdown", "keydown", "touchstart"];
    for (const event of events) list.addEventListener(event, stop, { once: true });
    align();
    return () => {
      stop();
      for (const event of events) list.removeEventListener(event, stop);
    };
  }, [targetIndex]);

  function closeSearch() {
    setSearch(undefined);
    setQuery("");
    setPage(0);
    findButton.current?.focus();
  }
  function openFile(file: string, open: boolean, mark?: boolean) {
    setTarget(undefined);
    setPage(current);
    if (mark !== undefined) {
      const seen = new Map(marks.seen);
      const change = changes?.find((c) => c.path === file);
      if (mark && change) seen.set(file, version(change));
      else seen.delete(file);
      marks.update({ seen });
    }
    if (query) setSearchOpen(new Map(searchOpen).set(file, open));
    const normal = query && mark === undefined ? review.open : new Map(review.open).set(file, open);
    review.update({ open: normal });
  }
  function render(change: Change) {
    const candidate = preview.data?.get(change.path);
    const done = undone.has(change.path) || candidate?.undone;
    const checked = checkedVersion(change);
    const focus = targetIndex >= 0 && filtered[targetIndex] === change;
    const open =
      focus ||
      (query
        ? (searchOpen.get(change.path) ?? true)
        : (review.open.get(change.path) ?? (!settings.diff.collapsed && !checked)));
    return (
      <div className={cx("fa", open && "open")} key={change.path} data-target={focus || undefined}>
        <div className="fh">
          <button
            type="button"
            className="f"
            aria-expanded={open}
            onClick={() => openFile(change.path, !open)}
          >
            <span className="ar">
              <Icon name="cr" size="xs" />
            </span>
            <Tag kind={change.kind} />
            <FileName file={change} cwd={task.workDir} />
            {!status.running &&
              (done ? (
                <span className="t12 k2">{text.undone}</span>
              ) : (
                candidate?.modified && <span className="t12 am">{text.modified}</span>
              ))}
            <span className="sp" />
            {!source && <LineCount added={change.additions ?? 0} removed={change.deletions ?? 0} />}
            <Squares {...change} />
          </button>
          {!whole && (
            <IconButton
              size="sm"
              icon="undo"
              label={text.undoFile}
              disabled={blocked || done || (!!candidate && !canSelect(candidate))}
              onClick={() => setDialog({ type: "undo", path: change.path })}
            />
          )}
          <Check
            className="seen"
            checked={checked}
            label={[text.seen, visiblePath(displayPath(task.workDir, change.path))].join(" ")}
            onChange={() => openFile(change.path, checked, !checked)}
          >
            {text.seen}
          </Check>
        </div>
        {open && (
          <Body
            taskId={taskId}
            turnId={turnId}
            scope={scope}
            change={change}
            api={api}
            review={review}
            layout={layoutValue}
            ignoreWhitespace={ignoreValue}
            search={query}
          />
        )}
      </div>
    );
  }
  return (
    <div className="oc-changes">
      {attach && (
        <RepositoryPicker
          projectDir={task.projectDir}
          task={task}
          close={() => showAttach(false)}
        />
      )}
      <div className="tl">
        {grouped && (
          <select
            className="fld sm oc-repo-base"
            aria-label={rt.title}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              choose("turn");
            }}
          >
            <option value="*">{rt.roots}</option>
            {repos
              .filter((r) => r.path)
              .map((r) => (
                <option key={r.path} value={r.path}>
                  {visiblePath(r.path)}
                </option>
              ))}
            <option value="">{repos.some((r) => !r.path) ? rt.original : rt.other}</option>
          </select>
        )}
        <ScopeMenu
          scope={scope}
          git={!!repo}
          history={() => setHistory(true)}
          setScope={choose}
          ignore={ignoreValue}
          setIgnore={setIgnore}
        />
        {task.workspace.kind === "copy" && grouped && (
          <IconButton icon="plus" label={rt.add} size="sm" onClick={() => showAttach(true)} />
        )}
        {!!changes?.length && (
          <>
            <span className="n k2">{text.files(active.length)}</span>
            {!source && <LineCount added={added} removed={removed} />}
          </>
        )}
        <span className="sp" />
        <button
          ref={findButton}
          type="button"
          className="ib sm"
          aria-label={text.search}
          title={text.search}
          aria-pressed={search !== undefined}
          onClick={() => {
            if (search === undefined) {
              setSearch("");
              requestAnimationFrame(() => input.current?.focus());
            } else closeSearch();
          }}
        >
          <Icon name="search" />
        </button>
        {!!changes?.length && (
          <span className="k2 n t12">
            {text.seen} {seen}/{changes.length}
          </span>
        )}
        <Segmented
          label={text.layout}
          size="sm"
          value={layoutValue}
          onChange={setLayout}
          options={[
            { value: "unified", label: text.unified },
            { value: "split", label: text.split },
          ]}
        />
        {!whole && !!active.length && !turn?.undone && (
          <Button size="sm" disabled={blocked} onClick={() => setDialog({ type: "undo" })}>
            <Icon name="undo" size="xs" />
            {text.undo}
          </Button>
        )}
        {!whole && turn?.canRedo && !status.running && (
          <Button size="sm" disabled={blocked} onClick={() => setDialog({ type: "redo" })}>
            <Icon name="redo" size="xs" />
            {text.redo}
          </Button>
        )}
      </div>
      {source && (
        <Compare
          workDir={gitDir}
          root={repo?.root}
          source={source}
          view={result.data?.git}
          change={choose}
          history={() => setHistory(true)}
          reload={result.retry}
        />
      )}
      {history && (
        <History
          workDir={gitDir}
          main={repo?.main}
          head={repo?.head}
          choose={choose}
          close={() => setHistory(false)}
        />
      )}
      {search !== undefined && (
        <div className="note oc-find">
          <Icon name="search" size="s" />
          <input
            aria-label={text.search}
            placeholder={text.search}
            ref={input}
            value={search}
            onChange={(e) => {
              setSearch(e.currentTarget.value);
              setSearchOpen(new Map());
              setTarget(undefined);
              setPage(0);
            }}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeSearch();
              }
            }}
          />
          {query && !!found.data && <span className="k2 t12">{text.files(filtered.length)}</span>}
          <IconButton icon="x" size="sm" label={text.closeSearch} onClick={closeSearch} />
        </div>
      )}
      <RecoveryBanner projectDir={projectDir} />
      <div className="pb" ref={listRef}>
        {result.data === null ? (
          <Problem
            message={source ? problem(result.error) : text.cannotRead}
            retry={result.retry}
          />
        ) : !changes ? (
          <Empty>
            <Spinner /> {text.loading}
          </Empty>
        ) : !changes.length ? (
          <Empty>{text.noChanges}</Empty>
        ) : query && found.data === null ? (
          <Problem message={text.cannotReadFile} retry={found.retry} />
        ) : query && !found.data ? (
          <Empty>
            <Spinner /> {text.searching}
          </Empty>
        ) : !files.length ? (
          <Empty>{text.notFound}</Empty>
        ) : (
          <>
            <Pager
              index={current}
              count={Math.ceil(filtered.length / perPage)}
              onChange={(i) => {
                setPage(i);
                setTarget(undefined);
                listRef.current?.scrollTo(0, 0);
              }}
            />
            {files.map((file, i) =>
              !source && grouped && filter === "*" ? (
                <div key={file.path}>
                  {(!i || group(files[i - 1] ?? file) !== group(file)) && (
                    <div className="oc-git-group k2">{visiblePath(group(file) || rt.other)}</div>
                  )}
                  {render(file)}
                </div>
              ) : (
                render(file)
              ),
            )}
          </>
        )}
        {preview.data === null && !whole && !blocked && (
          <Problem message={text.previewFailed} retry={preview.retry} />
        )}
        <Skipped files={skipped} cwd={task.workDir} />
      </div>
      {!source && (
        <Notes
          review={{ ...review, localOnly: review.localOnly || marks.localOnly }}
          cwd={task.workDir}
          onNotes={onNotes}
        />
      )}
      {dialog?.type === "undo" && (
        <UndoDialog
          task={task}
          turnId={turnId}
          path={dialog.path}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.type === "redo" && (
        <RedoDialog task={task} turnId={turnId} onClose={() => setDialog(undefined)} />
      )}
    </div>
  );
}

export function ChangesPanel(props: ChangesPanelProps) {
  const { taskId, turnId } = props.task;
  const id = props.turnId ?? turnId;
  const store = useStore();
  const ready = useApp((s) => s.ready);
  const turn = useApp((s) => s.details.get(taskId)?.turns.find((t) => t.turnId === id));
  useEffect(() => {
    if (ready) void store.open(taskId).catch(() => {});
  }, [store, ready, taskId]);
  return <Panel key={JSON.stringify([taskId, id, turn?.after])} {...props} turn={turn} />;
}
