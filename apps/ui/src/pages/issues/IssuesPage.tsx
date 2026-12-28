import {
  type IssueFilter,
  type IssueRef,
  type IssueResult,
  type IssueStatus,
  type IssueSummary,
  IssueTracker,
  issueId,
} from "@olivercode/contracts";
import { same, scopeOf } from "@olivercode/issues/core";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { relative } from "../../app/time.ts";
import { Button, Empty, Icon, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Detail } from "./Detail.tsx";
import { Editor } from "./Editor.tsx";
import { Outcome } from "./Review.tsx";
import {
  Buttons,
  Field,
  keyLabel,
  Loading,
  locationLabel,
  Modal,
  openSettings,
  ScopeSelect,
  SettingsButton,
  scopes,
  useAction,
  useRead,
  useStatus,
} from "./shared.tsx";
import { errorText, platform, issueText as t } from "./text.ts";

function Filters({
  status,
  rows,
  initial,
  apply,
  close,
}: {
  status: IssueStatus;
  rows: IssueSummary[];
  initial: IssueFilter;
  apply: (f: IssueFilter) => void;
  close: () => void;
}) {
  const { issues } = useClient();
  const [filter, set] = useState(initial);
  const [name, type] = useState("");
  const { busy, run } = useAction();
  const options = {
    state: rows.map((i) => i.state.name),
    label: rows.flatMap((i) => i.labels.map((x) => x.name)),
    assignee: rows.flatMap((i) => i.assignees.map((x) => x.name)),
    projectDir: status.bindings.map((b) => b.projectDir),
  };
  function save() {
    void run(async () => {
      if (name.trim()) await issues.saveView({ name: name.trim(), filter });
      apply(filter);
    });
  }
  return (
    <Modal title={t.views} busy={busy} close={close}>
      {!!status.views.length && (
        <div className="gp">
          {status.views.map((v) => (
            <div className="sr" key={v.name}>
              <button type="button" className="el bl" onClick={() => apply(v.filter)}>
                {v.name}
              </button>
              <span className="sp" />
              <IconButton
                size="sm"
                icon="trash"
                label={t.remove}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await issues.removeView({ name: v.name });
                  })
                }
              />
            </div>
          ))}
        </div>
      )}
      <Field label={t.search}>
        <input
          value={filter.query ?? ""}
          onChange={(e) => set({ ...filter, query: e.target.value })}
        />
      </Field>
      <div className="iss-pair">
        <Field label={t.platform}>
          <select
            value={filter.tracker ?? ""}
            onChange={(e) =>
              set({
                ...filter,
                scope: undefined,
                tracker: IssueTracker.safeParse(e.target.value).data,
              })
            }
          >
            <option value="">{t.all}</option>
            {IssueTracker.options.map((key) => (
              <option key={key} value={key}>
                {platform[key]}
              </option>
            ))}
          </select>
        </Field>
        <div className="iss-field">
          <span>{t.scope}</span>
          <ScopeSelect
            all
            status={status}
            choices={scopes(status).filter((s) => !filter.tracker || s.tracker === filter.tracker)}
            value={filter.scope}
            onChange={(scope) => set({ ...filter, scope })}
          />
        </div>
        {(["state", "label", "assignee", "projectDir"] as const).map((key) => (
          <Field
            key={key}
            label={
              { state: t.progress, label: t.labels, assignee: t.assignees, projectDir: t.project }[
                key
              ]
            }
          >
            <select
              value={filter[key] ?? ""}
              onChange={(e) => set({ ...filter, [key]: e.target.value || undefined })}
            >
              <option value="">{t.all}</option>
              {[...new Set(options[key])].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </div>
      <Field label={t.viewName}>
        <input
          maxLength={80}
          placeholder={t.viewName}
          value={name}
          onChange={(e) => type(e.target.value)}
        />
      </Field>
      <Buttons busy={busy} close={close} submit={save} ok={name.trim() ? t.save : t.apply} />
    </Modal>
  );
}
function matches(x: IssueSummary, filter: IssueFilter, status: IssueStatus) {
  const s = filter.scope;
  if (s && issueId(s) !== issueId(scopeOf(x.ref))) return false;
  if (
    filter.projectDir &&
    !status.bindings.some(
      (b) => same(x.ref, b) && b.projectDir === filter.projectDir && b.scopes.includes(x.ref.scope),
    )
  )
    return false;
  if (
    (filter.tracker && x.ref.tracker !== filter.tracker) ||
    (filter.state && x.state.name !== filter.state)
  )
    return false;
  if (
    (filter.label && !x.labels.some((l) => l.name === filter.label)) ||
    (filter.assignee && !x.assignees.some((a) => a.name === filter.assignee))
  )
    return false;
  const q = filter.query?.trim().toLowerCase();
  return (
    !q ||
    [
      x.title,
      x.author,
      keyLabel(x.ref),
      locationLabel(status, x.ref),
      ...x.labels.map((l) => l.name),
      ...x.assignees.map((a) => a.name),
    ].some((str) => str.toLowerCase().includes(q))
  );
}
function List({ status }: { status: IssueStatus }) {
  const { issues } = useClient();
  const route = useRoute();
  const { settings } = useSettings();
  const { busy, run } = useAction();
  const toast = useToast();
  const [filter, setFilter] = useState<IssueFilter>({});
  const [modal, show] = useState<"new" | "filter">();
  const [revision, reload] = useState(0);
  const [limit, more] = useState(50);
  const [outcome, setOutcome] = useState<IssueResult>();
  const [selection, select] = useState<IssueRef | undefined>(
    route.page === "issues" ? route.ref : undefined,
  );
  const response = useRead("issues", () => issues.list({ filter: {} }), "remote");
  const list = response.value;
  const rows = list?.issues.filter((x) => matches(x, filter, status)) ?? [];
  const selected = selection ?? rows[0]?.ref;
  const duplicate = new Set<string>();
  const seen = new Set<string>();
  for (const { ref } of rows) {
    const name = keyLabel(ref);
    if (seen.has(name)) duplicate.add(name);
    seen.add(name);
  }
  const active = Object.entries(filter).some(([key, value]) => key !== "query" && value);
  function apply(f: IssueFilter) {
    select(undefined);
    setFilter(f);
    more(50);
    show(undefined);
  }
  function resolve() {
    if (!filter.query?.trim()) return;
    void run(async () => {
      const found: IssueRef[] = [];
      for (const scope of filter.scope ? [filter.scope] : scopes(status)) {
        try {
          found.push(await issues.resolve({ scope, value: filter.query ?? "" }));
        } catch {
          /* A different scope. */
        }
      }
      const match = found[0];
      if (!match || found.length !== 1) {
        toast(errorText("wrong_scope"));
        return;
      }
      select(match);
    });
  }
  return (
    <div className="pg2">
      <div className="pl2">
        <div className="ph">
          <b>{t.title}</b>
          <span className="sp" />
          <IconButton icon="gear" size="sm" label={t.settings} onClick={openSettings} />
          <IconButton
            icon="reload"
            size="sm"
            label={t.refresh}
            onClick={() => {
              response.refresh();
              reload((v) => v + 1);
            }}
          />
          <IconButton
            icon="filter"
            size="sm"
            label={t.views}
            className={active ? "bl" : undefined}
            onClick={() => show("filter")}
          />
          <IconButton icon="plus" size="sm" label={t.add} onClick={() => show("new")} />
        </div>
        <div className="srch iss-search">
          <Icon name="search" size="s" />
          <input
            aria-label={t.search}
            value={filter.query ?? ""}
            maxLength={512}
            placeholder={t.search}
            onChange={(e) => apply({ ...filter, query: e.target.value })}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229 &&
                filter.query?.includes("/")
              )
                resolve();
            }}
          />
          {filter.query?.includes("/") && (
            <IconButton icon="cr" label={t.open} size="sm" disabled={busy} onClick={resolve} />
          )}
          {(active || filter.query) && (
            <IconButton icon="x" size="sm" label={t.reset} onClick={() => apply({})} />
          )}
        </div>
        <div className="lst">
          {status.pending.map((p) => (
            <div className="iss-outcome" key={p.planId}>
              {t.pending} · {locationLabel(status, p.scope)} {p.key}
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setOutcome(await issues.recheck({ planId: p.planId }));
                  })
                }
              >
                {t.recheck}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                title={t.dismissHint}
                onClick={() =>
                  void run(async () => {
                    await issues.dismiss({ planId: p.planId });
                  })
                }
              >
                {t.dismiss}
              </Button>
            </div>
          ))}
          {outcome && <Outcome result={outcome} />}
          {!list ? (
            <Loading {...response} />
          ) : (
            <>
              {list.errors.map((e) => (
                <div className="iss-outcome" role="alert" key={issueId(e.scope)}>
                  {locationLabel(status, e.scope)} · {errorText(e.code)}
                </div>
              ))}
              {!!list.truncated.length && <p className="k2">{t.olderWarning}</p>}
              {!rows.length && <Empty>{active || filter.query ? t.noMatches : t.empty}</Empty>}
              {rows.slice(0, limit).map((x) => {
                const key = issueId(x.ref);
                const chosen = selected && key === issueId(selected);
                return (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={!!chosen}
                    title={locationLabel(status, x.ref)}
                    className={`row li2${chosen ? " on" : ""}`}
                    onClick={() => select(x.ref)}
                  >
                    <span className={x.state.name === "要做" ? "gr" : "bl"}>
                      <Icon name="issue" />
                    </span>
                    <span className="b el">{x.title}</span>
                    <span className="k2 t12">{relative(x.updatedAt, settings.clock)}</span>
                    <span className="s">
                      <span className="k2 n el">
                        {keyLabel(x.ref)}
                        {" · "}
                        {duplicate.has(keyLabel(x.ref))
                          ? locationLabel(status, x.ref)
                          : platform[x.ref.tracker]}
                      </span>
                      <span className="sp" />
                      {x.priority?.name === t.urgent && <span className="tag D">{t.urgent}</span>}
                      <span className="tag X el">{x.state.name}</span>
                    </span>
                  </button>
                );
              })}
              {limit < rows.length && (
                <Button size="sm" onClick={() => more((n) => n + 50)}>
                  {t.more}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {selected ? (
        <Detail
          key={issueId(selected)}
          status={status}
          revision={revision}
          issue={selected}
          focus={
            route.page === "issues" && route.ref && issueId(route.ref) === issueId(selected)
              ? route.focus
              : undefined
          }
        />
      ) : (
        <div className="pd2">
          <Empty>{t.title}</Empty>
        </div>
      )}
      {modal === "filter" && (
        <Filters
          initial={filter}
          apply={apply}
          close={() => show(undefined)}
          rows={list?.issues ?? []}
          status={status}
        />
      )}
      {modal === "new" && (
        <Editor
          status={status}
          initial={selected}
          close={() => show(undefined)}
          select={(ref) => {
            apply({});
            select(ref);
          }}
        />
      )}
    </div>
  );
}
export default function IssuesPage() {
  const status = useStatus();
  return (
    <main className="mid pn iss-page">
      {!status.value ? (
        <Loading {...status} />
      ) : status.value.connections.length ? (
        <List status={status.value} />
      ) : (
        <Empty>
          <p>{t.noAccounts}</p>
          <SettingsButton />
        </Empty>
      )}
    </main>
  );
}
