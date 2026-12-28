import type { ForgeFilter, ForgePull, ForgeScope } from "@olivercode/contracts";
import { useCallback, useMemo, useState } from "react";
import { useClient } from "../../app/client.tsx";
import type { Route } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { useResource } from "../../diff/queries.ts";
import { Button, Empty, Icon, IconButton, Segmented } from "../../kit/basic.tsx";
import { openRepository, projectLink } from "../git/links.ts";
import { useCloseRange } from "./BatchClose.tsx";
import { Details } from "./Details.tsx";
import { Guides } from "./Guides.tsx";
import { parseAddress, Settings } from "./Settings.tsx";
import { Sites } from "./Sites.tsx";
import { matchesPull } from "./selection.ts";
import {
  Badge,
  Check,
  Dialog,
  date,
  Pending,
  repository,
  same,
  useAction,
  useLinks,
} from "./shared.tsx";
import { Create } from "./TaskActions.tsx";
import { api, checks, sites, states, t, who } from "./text.ts";
import { TaskPicker } from "./Watch.tsx";

type Location = Extract<Route, { page: "pr" }>;
const defaults: ForgeFilter = {
  query: "",
  who: "all",
  state: "all",
  check: "all",
  sort: "updated",
  label: "",
  author: "",
};
function Filters({
  scope,
  value,
  set,
  close,
}: {
  scope: ForgeScope;
  value: ForgeFilter;
  set: (v: ForgeFilter) => void;
  close: () => void;
}) {
  const { forge } = useClient(),
    { run, error, busy } = useAction();
  const [name, setName] = useState(""),
    [v, update] = useState(value);
  const saved = useResource(useCallback(() => forge.views(scope), [forge, scope]));
  function apply(data: ForgeFilter) {
    set(data);
    close();
  }
  return (
    <Dialog label={t.filters} close={close} busy={busy} error={error}>
      {saved.data ? (
        saved.data.views.map((x) => (
          <div key={x.name} className="pr-row">
            <Button className="sp" onClick={() => apply(x.filter)}>
              {x.name}
            </Button>
            <IconButton
              icon="x"
              label={t.remove}
              onClick={() =>
                run(async () => {
                  await forge.saveView({ ...scope, name: x.name, filter: null });
                  saved.retry();
                })
              }
            />
          </div>
        ))
      ) : (
        <Pending {...saved} />
      )}
      {(["query", "author", "label"] as const).map((k) => (
        <input
          key={k}
          className="fld"
          maxLength={100}
          aria-label={k === "query" ? t.search : k === "author" ? t.by : t.label}
          placeholder={k === "query" ? t.search : k === "author" ? t.by : t.label}
          value={v[k]}
          onChange={(e) => update({ ...v, [k]: e.target.value })}
        />
      ))}
      <label className="pr-row">
        <span className="sp">合并进度</span>
        <select
          className="fld"
          value={v.readiness ?? "all"}
          onChange={(e) => update({ ...v, readiness: e.target.value as ForgeFilter["readiness"] })}
        >
          <option value="all">全部</option>
          <option value="review">还需要别人看</option>
          <option value="ready">可以合并了</option>
        </select>
      </label>
      {(["state", "check", "who", "sort"] as const).map((k) => (
        <label key={k} className="pr-row">
          <span className="sp">
            {k === "state"
              ? t.state
              : k === "check"
                ? t.checks
                : k === "who"
                  ? t.authorFilter
                  : t.sort}
          </span>
          <select
            className="fld"
            value={v[k]}
            onChange={(e) => update({ ...v, [k]: e.target.value })}
          >
            {Object.entries(
              k === "state"
                ? states
                : k === "check"
                  ? checks
                  : k === "who"
                    ? { all: t.all, requested: t.requested, mine: t.mine, linked: t.linked }
                    : { updated: t.updated, number: t.number },
            ).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <div className="pr-row">
        <input
          className="fld sp"
          maxLength={100}
          aria-label={t.viewName}
          placeholder={t.viewName}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button
          disabled={!name.trim() || busy}
          onClick={() =>
            run(async () => {
              await forge.saveView({ ...scope, name: name.trim(), filter: v });
              apply(v);
            })
          }
        >
          {t.save}
        </Button>
      </div>
      <div className="bs">
        <Button onClick={() => apply(defaults)}>{t.reset}</Button>
        <Button kind="primary" onClick={() => apply(v)}>
          {t.ok}
        </Button>
      </div>
    </Dialog>
  );
}
function Page({
  scope,
  location,
  change,
  create,
  settings,
}: {
  scope: ForgeScope;
  location: Location;
  change: () => void;
  create?: () => void;
  settings: () => void;
}) {
  const { forge } = useClient(),
    links = useLinks();
  const [filter, set] = useState(defaults),
    [filters, setFilters] = useState(false),
    [selected, select] = useState(location.number);
  const [pages, append] = useState<ForgePull[][]>([]),
    [last, end] = useState(false);
  const { busy, run, error } = useAction();
  const q = useResource(
    useCallback(
      () => forge.list({ ...scope, page: 1, taskId: location.taskId }),
      [scope, forge, location.taskId],
    ),
  );
  const all = [...(q.data?.pulls ?? []), ...pages.flat()];
  const list = all.filter(
    (p, i) =>
      all.findIndex((x) => x.number === p.number) === i &&
      (filter.who === "all" ||
        (filter.who === "mine" && p.author === scope.account) ||
        (filter.who === "requested" && p.requested) ||
        (filter.who === "linked" && links.some((l) => same(l, scope) && l.number === p.number))) &&
      (filter.state === "all" ||
        (filter.state === "draft" && p.draft) ||
        p.state === filter.state) &&
      (filter.check === "all" || p.checks === filter.check) &&
      (!filter.author || p.author === filter.author) &&
      (!filter.label || p.labels.includes(filter.label)) &&
      matchesPull(p, filter.query, filter.readiness),
  );
  if (filter.sort === "number") list.sort((a, b) => b.number - a.number);
  const number = selected ?? list[0]?.number;
  const load = useCallback(
    () => forge.detail({ ...scope, number: number ?? 0, taskId: location.taskId }),
    [scope, forge, number, location.taskId],
  );
  const detail = useResource(number ? load : null);
  const batch = useCloseRange(list, scope, refresh);
  const [jump, setJump] = useState<{ number: number; id: string }>();
  function refresh() {
    batch.clear();
    append([]);
    end(false);
    q.retry();
    detail.retry();
  }
  function apply(v: ForgeFilter) {
    batch.clear();
    set(v);
    select(undefined);
  }
  return (
    <div className="pg2 pr-main">
      <div className="pl2">
        <div className="ph">
          <b>{t.title}</b>
          <span className="sp" />
          {create && <IconButton icon="plus" label={t.open} size="sm" onClick={create} />}
          <IconButton icon="filter" label={t.filters} size="sm" onClick={() => setFilters(true)} />
          <IconButton icon="reload" label={t.reload} size="sm" onClick={refresh} />
        </div>
        <div className="pr-controls">
          <div className="pr-row">
            <button
              className="pr-address f sp"
              type="button"
              title={repository(scope.repo)}
              onClick={change}
            >
              <Icon name="branch" size="s" />
              <span className="el">
                {scope.repo.site && `${sites[scope.repo.site.kind].label} · `}
                {scope.repo.owner}/{scope.repo.name}
              </span>
              <Icon name="cd" size="xs" />
            </button>
            <IconButton size="sm" icon="gear" label={t.accounts} onClick={settings} />
          </div>
          <input
            className="fld sm"
            aria-label="查找合并请求"
            placeholder="编号、标题或分支"
            value={filter.query}
            onChange={(e) => apply({ ...filter, query: e.target.value })}
          />
          {!scope.repo.site && batch.controls}
          <Segmented
            size="sm"
            wide
            label={t.filters}
            value={filter.who}
            onChange={(who) => apply({ ...filter, who })}
            options={
              [
                { value: "all", label: t.all },
                { value: "requested", label: t.requested },
                { value: "mine", label: t.mine },
                ...(filter.who === "linked" ? [{ value: "linked" as const, label: t.linked }] : []),
              ] as const
            }
          />
        </div>
        <div className="lst">
          {!q.data ? (
            <Pending {...q} />
          ) : !list.length ? (
            <Empty>{all.length ? t.empty : t.none}</Empty>
          ) : (
            list.map((p) => (
              <button
                key={p.number}
                type="button"
                className={`row li2${p.number === number ? " on" : ""}`}
                aria-pressed={p.number === number || batch.selected(p)}
                title={scope.repo.site ? undefined : "按住 Shift 拖动可选择多项，按 Esc 取消"}
                data-selected={batch.selected(p) || undefined}
                onPointerDown={(e) => {
                  if (!scope.repo.site && e.button === 0 && e.shiftKey) {
                    e.preventDefault();
                    batch.start(p);
                  }
                }}
                onPointerEnter={(e) => {
                  if (e.buttons === 1) batch.extend(p);
                }}
                onClick={(e) => {
                  if (!e.shiftKey) select(p.number);
                }}
              >
                <span className={p.state === "merged" ? "pu" : p.state === "closed" ? "k2" : "gr"}>
                  <Icon name="merge" />
                </span>
                <span className="b el">{p.title}</span>
                <span className="k2 t12">{date(p.updatedAt)}</span>
                <span className="s">
                  <Check state={p.checks} compact />
                  <span className="k2 n el">
                    #{p.number}　{p.author === scope.account ? t.own : who(p.author)}
                  </span>
                  <span className="sp" />
                  <Badge p={p} />
                </span>
              </button>
            ))
          )}
          {q.data?.more && !last && (
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await forge.list({
                    ...scope,
                    page: pages.length + 2,
                    taskId: location.taskId,
                  });
                  append([...pages, r.pulls]);
                  end(!r.more);
                })
              }
            >
              {t.loadMore}
            </Button>
          )}
          {error != null && <Pending error={error} />}
        </div>
        <div className="pr-bottom">
          <Button kind="outline" size="sm" onClick={change}>
            <Icon name="link" size="s" />
            {t.copy}
          </Button>
          <span className="sp" />
          <Guides scope={scope} pulls={list} refresh={refresh} />
          <span className="k2 t12 el">@{scope.account}</span>
        </div>
      </div>
      {!number ? (
        <div className="pd2">{q.data && <Empty>{t.empty}</Empty>}</div>
      ) : detail.data ? (
        <Details
          key={`${number}-${detail.data.head}${detail.data.base}`}
          d={detail.data}
          scope={scope}
          taskId={location.taskId}
          select={select}
          refresh={(id) => {
            setJump(id ? { number, id } : undefined);
            select(number);
            refresh();
          }}
          threadId={jump?.number === number ? jump.id : undefined}
          initial={
            jump?.number === number
              ? "files"
              : number === location.number
                ? location.tab
                : undefined
          }
          merge={number === location.number && location.merge}
        />
      ) : (
        <div className="pd2">
          <Pending {...detail} />
        </div>
      )}
      {filters && (
        <Filters scope={scope} value={filter} set={apply} close={() => setFilters(false)} />
      )}
    </div>
  );
}
export default function PrPage({ route }: { route: Location }) {
  const { forge } = useClient(),
    tasks = useApp((s) => s.tasks),
    links = useLinks();
  const [current, set] = useState(route),
    [address, edit] = useState(""),
    [show, setShow] = useState<"choose" | "settings" | "create">();
  const [taskId, setTask] = useState(
    route.taskId ??
      links[0]?.taskId ??
      [...tasks.values()].find((x) => !x.sideOf && !x.folderMissing)?.taskId,
  );
  const chosen = taskId ? tasks.get(taskId) : undefined;
  const target = useCallback(() => forge.target({ taskId: taskId ?? "" }), [forge, taskId]);
  const q = useResource(taskId ? target : null);
  const repo = current.repo ?? q.data?.repo ?? (!route.taskId ? links[0]?.repo : undefined);
  const load = useCallback(
    () => forge.connection({ host: repo?.host ?? "github.com", repo }),
    [forge, repo],
  );
  const connection = useResource(repo ? load : null);
  const active = connection.data?.active;
  const scope = useMemo(
    () => (repo && active ? { repo, account: active } : undefined),
    [repo, active],
  );
  const parsed = projectLink(address.trim()) ?? parseAddress(address, repo);
  const choose = () => {
    const destination = address.trim()
      ? parsed
      : q.data?.repo
        ? { repo: q.data.repo, number: undefined }
        : undefined;
    if (!destination) return;
    if (!openRepository(address.trim(), taskId)) set({ page: "pr", taskId, ...destination });
    setShow(undefined);
    edit("");
  };
  const mayOpen =
    !!repo?.site &&
    q.data?.repo?.site?.id === repo.site.id &&
    !!connection.data?.access?.abilities.includes("open");
  const picker = (
    <div className="pr-picker">
      <Sites
        choose={(repo) => {
          set({ page: "pr", repo });
          setShow(undefined);
          edit("");
        }}
      />
      <TaskPicker taskId={taskId} choose={setTask} />
      <input
        aria-label={t.address}
        className="fld"
        value={address}
        onChange={(e) => edit(e.target.value)}
        placeholder={t.addressHint}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) choose();
        }}
      />
      {address && !parsed && <p>{t.badAddress}</p>}
      {q.error != null && !address && <Pending {...q} />}
      <div className="pr-row">
        {chosen && (!q.data?.repo?.site || mayOpen) && (
          <Button onClick={() => setShow("create")}>{q.data?.repo ? t.open : t.publish}</Button>
        )}
        <span className="sp" />
        <Button kind="primary" disabled={address ? !parsed : !q.data?.repo} onClick={choose}>
          {t.openRepo}
        </Button>
      </div>
    </div>
  );
  return (
    <main className="mid pn pr-page">
      {scope && connection.data?.api === "ok" ? (
        <Page
          key={
            (scope.repo.site?.id ?? repository(scope.repo)) +
            scope.account +
            current.number +
            current.taskId
          }
          location={{
            ...current,
            taskId:
              current.taskId ??
              (q.data?.repo && repository(q.data.repo) === repository(scope.repo)
                ? taskId
                : undefined),
          }}
          scope={scope}
          create={
            !scope.repo.site || mayOpen ? () => setShow(chosen ? "create" : "choose") : undefined
          }
          change={() => setShow("choose")}
          settings={() => setShow("settings")}
        />
      ) : (
        <div className="pb pr-start">
          <h2>{t.title}</h2>
          {!repo && taskId && q.data === undefined ? (
            <Pending {...q} />
          ) : (
            <>
              <p>{repo ? repository(repo) : t.missingRepo}</p>
              {picker}
              {repo && !connection.data ? (
                <Pending {...connection} />
              ) : (
                <>
                  <p>{connection.data && api[connection.data.api]}</p>
                  <div className="gp">
                    {repo?.site ? (
                      <Sites changed={connection.retry} />
                    ) : (
                      <Settings repo={repo} changed={connection.retry} />
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
      {show === "choose" && (
        <Dialog label={t.selectRepo} close={() => setShow(undefined)}>
          {picker}
        </Dialog>
      )}
      {show === "settings" && (
        <Dialog label={t.accounts} close={() => setShow(undefined)}>
          {repo?.site ? (
            <Sites changed={connection.retry} />
          ) : (
            <Settings repo={repo} changed={connection.retry} />
          )}
        </Dialog>
      )}
      {show === "create" && chosen && (
        <Create
          task={chosen}
          mode={q.data?.repo ? "open" : "publish"}
          close={() => setShow(undefined)}
        />
      )}
    </main>
  );
}
