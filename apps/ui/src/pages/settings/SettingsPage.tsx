import { Fragment, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go, useRoute } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { mockScene } from "../../composer/model.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { useAiResults } from "./AiSearch.tsx";
import { AiSettings, ImportDialog } from "./ai";
import { Confirm, type Confirmation } from "./Confirm.tsx";
import { type Catalog, navigation, type SettingRow, search, sectionOf } from "./catalog.ts";
import { useManagement } from "./Management.tsx";
import { type Ask, usePreferenceGroups } from "./Preferences.tsx";
import { useProjectGroups } from "./Projects.tsx";
import { sections, shared, words as w } from "./text.ts";
import { usePreferences } from "./useAction.ts";
import "./settings.css";

function Rows({ rows }: { rows: SettingRow[] }) {
  return (
    <div className="gp">
      {rows.map((r) => (
        <Fragment key={r.id}>{r.content}</Fragment>
      ))}
    </div>
  );
}

export default function SettingsPage() {
  const route = useRoute();
  const scene = mockScene(useClient());
  const [initial] = useState(route);
  const requested = route.page === "settings" ? route.section : undefined;
  const section =
    route === initial && requested === "ai" && (scene === "saic" || scene === "addai")
      ? scene
      : requested;
  const key = sectionOf(section);
  const [searchBox, setSearchBox] = useState(() => ({
    route,
    value: section === "sfind" || (section === "find" && scene === "sfind") ? w.sampleQuery : "",
  }));
  const input = searchBox.route === route ? searchBox.value : "";
  const setInput = (value: string) => setSearchBox({ route, value });
  const [importing, setImporting] = useState(false);
  const query = input.trim();
  const [confirm, setConfirm] = useState<{ info: Confirmation; apply: () => Promise<boolean> }>();
  const ask: Ask = (info, apply) => setConfirm({ info, apply });
  const ready = useApp((s) => s.ready);
  const tasks = useApp((s) => s.tasks);
  const agents = useApp((s) => s.agents);
  const preferences = usePreferences();
  const { saving } = preferences;
  const management = useManagement(
    preferences,
    ask,
    tasks,
    !!query || key === "back" || key === "mnt",
  );
  const projects = useProjectGroups(ask, tasks, query, () => setImporting(true));
  const groups = usePreferenceGroups({
    ...preferences,
    ask,
    agents: [...agents.values()].map((a) => a.status),
    mac: management.mac,
    space: management.space,
    trusted: projects.trusted,
  });
  const busy = saving || management.busy;
  const open = (section: string) => {
    setInput("");
    go({ page: "settings", section });
  };
  const catalog: Catalog = {
    ...groups,
    proj: projects.proj,
    arc: management.arc,
    mnt: management.mnt,
    about: management.about,
    ai: useAiResults(!!query, open),
  };
  const matches = query ? search(catalog, query) : [];
  const agentId =
    section === "saic"
      ? "codex"
      : section?.startsWith("ai/agent/")
        ? section.slice("ai/agent/".length)
        : undefined;
  const back = () => go({ page: "new" });

  return (
    <>
      <aside className="side pn settings-side">
        <div className="st1">
          <Button onClick={back}>
            <Icon name="cl" size="s" />
            {w.back}
          </Button>
        </div>
        <div className="settings-search">
          <div className="srch">
            <Icon name="search" size="s" />
            <input
              aria-label={w.search}
              placeholder={w.search}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape" && input) {
                  e.preventDefault();
                  e.stopPropagation();
                  setInput("");
                }
                const match = matches.length === 1 && matches[0];
                if (e.key === "Enter" && match)
                  open((match.rows.length === 1 && match.rows[0]?.target) || match.key);
              }}
            />
            {input && (
              <IconButton label={shared.cancel} size="sm" icon="x" onClick={() => setInput("")} />
            )}
          </div>
        </div>
        <nav className="lst">
          {navigation.map(({ group, items }) => (
            <Fragment key={group}>
              <div className="gh">{group}</div>
              {items.map(([id, icon]) => {
                const selected = key === id && !query;
                return (
                  <button
                    type="button"
                    className={cx("nav", selected && "on")}
                    aria-current={selected ? "page" : undefined}
                    key={id}
                    onClick={() => open(id)}
                  >
                    <Icon name={icon} />
                    {sections[id]}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </aside>
      <main className="mid pn settings-main">
        <div className="scr" key={query ? "search" : key}>
          <div className="set">
            {busy && (
              <div className="settings-busy k2" role="status">
                <Spinner />
                {saving ? shared.saving : shared.working}
              </div>
            )}
            {!ready ? (
              <Empty>{shared.loading}</Empty>
            ) : key === "ai" && !query ? (
              <AiSettings key={section} initialAgentId={agentId} initialAdd={section === "addai"} />
            ) : (
              <fieldset
                className="settings-content"
                aria-busy={busy}
                aria-disabled={busy}
                onClickCapture={(e) => {
                  // Native disabled drops keyboard focus during even a short disk write.
                  if (busy) {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
              >
                <h2>{query ? w.searchTitle(query) : sections[key]}</h2>
                {query ? (
                  matches.length ? (
                    matches.map((match) => (
                      <Fragment key={match.key}>
                        <h5>
                          <button type="button" className="bl" onClick={() => open(match.key)}>
                            {sections[match.key]}
                          </button>
                        </h5>
                        <Rows rows={match.rows} />
                      </Fragment>
                    ))
                  ) : (
                    <Empty>{w.notFound}</Empty>
                  )
                ) : (
                  catalog[key].map(({ label, rows }) => (
                    <Fragment key={label || rows[0]?.id}>
                      {label && <h5>{label}</h5>}
                      <Rows rows={rows} />
                    </Fragment>
                  ))
                )}
              </fieldset>
            )}
          </div>
        </div>
      </main>
      {(importing || section === "ai/import") && (
        <ImportDialog
          onClose={() => {
            setImporting(false);
            if (section === "ai/import") open("proj");
          }}
        />
      )}
      {projects.dialog}
      {management.dialog}
      {confirm && (
        <Confirm
          info={confirm.info}
          busy={busy}
          onClose={() => setConfirm(undefined)}
          onConfirm={() =>
            void confirm.apply().then((ok) => {
              if (ok) setConfirm(undefined);
            })
          }
        />
      )}
    </>
  );
}
