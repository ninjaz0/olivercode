import { Fragment, useState } from "react";
import { go, useRoute } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import AiSettings from "./ai";
import { Confirm, type Confirmation } from "./Confirm.tsx";
import { group, item } from "./Controls.tsx";
import { type Catalog, navigation, type SettingRow, search, sectionOf } from "./catalog.ts";
import { useManagement } from "./Management.tsx";
import { type Ask, usePreferenceGroups } from "./Preferences.tsx";
import { useProjectGroups } from "./Projects.tsx";
import { agentName, type Section, sections, shared, words as w } from "./text.ts";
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
  const section = route.page === "settings" ? route.section : undefined;
  const key = sectionOf(section);
  const [input, setInput] = useState("");
  const query = input.trim();
  const [confirm, setConfirm] = useState<{ info: Confirmation; apply: () => Promise<boolean> }>();
  const ask: Ask = (info, apply) => setConfirm({ info, apply });
  const ready = useApp((s) => s.ready);
  const tasks = useApp((s) => s.tasks);
  const agents = useApp((s) => s.agents);
  const preferences = usePreferences();
  const { saving, settings } = preferences;
  const management = useManagement(
    preferences,
    ask,
    tasks,
    !!query || key === "back" || key === "mnt",
  );
  const projects = useProjectGroups(ask, tasks, query, () => {
    setInput("");
    go({ page: "settings", section: "ai/import" });
  });
  const groups = usePreferenceGroups({
    ...preferences,
    ask,
    agents: [...agents.values()].map((a) => a.status),
    mod: management.mod,
    space: management.space,
    trusted: projects.trusted,
  });
  const busy = saving || management.busy;
  const open = (section: Section) => {
    setInput("");
    go({ page: "settings", section });
  };
  const catalog: Catalog = {
    ...groups,
    proj: projects.proj,
    arc: management.arc,
    mnt: management.mnt,
    about: management.about,
    ai: [
      group(
        "",
        item(
          shared.agent,
          <button type="button" className="sr" onClick={() => open("ai")}>
            <span>{shared.agent}</span>
            <span className="v">
              <Icon name="cr" />
            </span>
          </button>,
          ...[...agents.keys()].map(agentName),
        ),
      ),
    ],
  };
  const matches = query ? search(catalog, query) : [];
  const zoom = { small: 0.93, normal: 1, large: 1.1 }[settings.textSize];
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
                if (e.key === "Enter" && matches.length === 1 && matches[0]) open(matches[0].key);
              }}
            />
            {input && (
              <IconButton label={shared.cancel} size="sm" icon="x" onClick={() => setInput("")} />
            )}
          </div>
        </div>
        <nav className="lst" style={{ zoom }}>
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
      <main className="mid pn settings-main" data-motion={settings.motion}>
        <div className="scr" key={query ? "search" : key}>
          <div className="set" style={{ zoom }}>
            {busy && (
              <div className="settings-busy k2" role="status">
                <Spinner />
                {saving ? shared.saving : shared.working}
              </div>
            )}
            {!ready ? (
              <Empty>{shared.loading}</Empty>
            ) : key === "ai" && !query ? (
              <AiSettings openImport={section === "ai/import"} />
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
