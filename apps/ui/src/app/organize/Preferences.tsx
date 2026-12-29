import type { Organizer } from "@olivercode/contracts";
import { useState } from "react";
import { Button, IconButton, Segmented, Toggle } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { useRoute } from "../route.ts";
import { useSettings } from "../settings.tsx";
import { useSave } from "../shared.tsx";
import { useApp } from "../store.ts";
import { text } from "../text.ts";
import { clear, defaults, nextOrder, type View } from "./model.ts";
import { o } from "./text.ts";
import { applyView, setFilter, snapshot, suggestion, useFilter } from "./views.ts";

type Fields = "row" | "cards" | "entries" | "hiddenPanels" | "proactive" | "inMain";
const fields = {
  row: ["agent", "title", "time", "status", "pull", "project"],
  cards: ["steps", "changes", "helpers", "terminal"],
  entries: ["auto", "usage", "pr", "issues", "board", "tools"],
  hiddenPanels: [
    "changes",
    "web",
    "files",
    "terminal",
    "side",
    "helpers",
    "pr",
    "issues",
    "devices",
  ],
  proactive: ["helpers", "pr", "changes"],
  inMain: ["side", "helpers"],
} as const;
type Field = (typeof fields)[Fields][number];
const initial = {
  row: fields.row.slice(0, -1),
  entries: fields.entries.slice(0, 4),
  cards: fields.cards,
};
function List({
  name,
  prefs,
  change,
}: {
  name: Fields;
  prefs: Organizer;
  change: (patch: Partial<Organizer>) => void;
}) {
  const invert = name === "hiddenPanels";
  const sort = name === "row" || name === "entries" || name === "cards";
  const selected: readonly Field[] =
    prefs[name] ??
    (name === "row" && prefs.suggestedRow ? prefs.suggestedRow : sort ? initial[name] : []);
  const options: readonly Field[] = fields[name];
  const update = (next: string[]) => change({ [name]: next });
  const ids = sort ? [...selected, ...options.filter((v) => !selected.includes(v))] : options;
  return (
    <div className="oc-fields">
      {ids.map((id, i) => {
        const checked = selected.includes(id);
        function move(j: number) {
          const anchor = selected[j];
          if (anchor) update(nextOrder([...selected], id, anchor, j > i));
        }
        return (
          <div className="f" key={id}>
            <span>{o[id]}</span>
            <span className="sp" />
            {sort && checked && (
              <>
                <IconButton
                  size="sm"
                  icon="up"
                  label={o.up + o[id]}
                  disabled={i === 0}
                  onClick={() => move(i - 1)}
                />
                <IconButton
                  size="sm"
                  icon="cd"
                  label={o.down + o[id]}
                  disabled={i === selected.length - 1}
                  onClick={() => move(i + 1)}
                />
              </>
            )}
            {!(name === "row" && id === "title") &&
              !(name === "cards" && checked && selected.length === 1) && (
                <Toggle
                  label={o[id]}
                  checked={checked !== invert}
                  onChange={() =>
                    update(checked ? selected.filter((v) => v !== id) : [...selected, id])
                  }
                />
              )}
          </div>
        );
      })}
    </div>
  );
}
export function Preferences({
  initialTab,
  close,
}: {
  initialTab: "view" | "row";
  close: () => void;
}) {
  const { settings } = useSettings();
  const prefs = settings.organizer ?? defaults;
  const [tab, setTab] = useState<Fields | "view" | "behavior">(initialTab);
  const save = useSave();
  const filter = useFilter();
  const route = useRoute();
  const reply = useApp((s) =>
    route.page === "task"
      ? s.details
          .get(route.taskId)
          ?.entries.findLast((e) => e.kind === "message" && e.role === "assistant")
      : undefined,
  );
  const recommended = suggestion(reply?.kind === "message" ? reply.text : undefined);
  const [selected, select] = useState("");
  const [name, rename] = useState("");
  const toast = useToast();
  const trimmed = name.trim();
  const change = (patch: Partial<Organizer>) => save({ organizer: { ...prefs, ...patch } });
  const item = prefs.views.find((v) => v.id === selected);
  const conflict = prefs.views.some((v) => v.id !== selected && v.name === trimmed);
  const valid = !!trimmed && !conflict;
  async function chooseView(view: View) {
    if (await save(applyView(settings, view))) {
      setFilter(view);
      close();
    }
  }
  const edit = (view?: View) => {
    select(view?.id ?? "");
    rename(view?.name ?? "");
  };
  const replace = async (next?: View) => {
    if (
      await change({
        views: item
          ? prefs.views.flatMap((v) => (v.id === selected ? (next ? [next] : []) : [v]))
          : next
            ? [...prefs.views, next]
            : prefs.views,
      })
    ) {
      edit(next);
      toast(o.saved);
    }
  };
  const group = (title: string, children: React.ReactNode) => (
    <div className="f">
      <span>{title}</span>
      <span className="sp" />
      {children}
    </div>
  );
  return (
    <Sheet label={o.customize} width={566} onClose={close} className="oc-preferences">
      <div className="f">
        <h3>{o.customize}</h3>
        <span className="sp" />
        <IconButton icon="x" label={o.close} onClick={close} />
      </div>
      <div className="oc-prefs-body">
        <div className="oc-sections">
          {(["view", "row", "cards", "entries", "hiddenPanels", "behavior"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              className="mi"
              onClick={() => setTab(key)}
            >
              {key === "hiddenPanels" ? o.panels : o[key]}
            </button>
          ))}
        </div>
        <div className="oc-layout">
          {tab === "view" ? (
            <>
              <div className="f">
                <input
                  type="search"
                  aria-label={o.search}
                  className="fld"
                  maxLength={200}
                  value={filter.search}
                  placeholder={o.search}
                  onChange={(e) => setFilter({ ...filter, search: e.target.value })}
                />
                <Button
                  size="sm"
                  onClick={() => {
                    setFilter(clear);
                    void save({ sidebar: { ...settings.sidebar, hiddenFolders: [] } });
                  }}
                >
                  {o.clear}
                </Button>
              </div>
              {group(
                o.unread,
                <Toggle
                  label={o.unread}
                  checked={filter.unread}
                  onChange={(unread) => setFilter({ ...filter, unread })}
                />,
              )}
              <Segmented
                size="sm"
                wide
                label={o.sort}
                value={prefs.sort}
                options={(["default", "recent", "created"] as const).map((value) => ({
                  value,
                  label: o[value],
                }))}
                onChange={(sort) => void change({ sort })}
              />
              <Segmented
                size="sm"
                wide
                label={o.grouping}
                value={prefs.grouping}
                options={(["folder", "repository"] as const).map((value) => ({
                  value,
                  label: o[value],
                }))}
                onChange={(grouping) => void change({ grouping })}
              />
              <div className="f">
                <b>{o.view}</b>
                <span className="sp" />
                {item && (
                  <Button size="sm" onClick={() => edit()}>
                    {o.saveView}
                  </Button>
                )}
              </div>
              <div className="f">
                <input
                  className="fld"
                  placeholder={o.viewName}
                  aria-label={o.viewName}
                  maxLength={64}
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                />
                {item ? (
                  <Button
                    size="sm"
                    disabled={!valid || trimmed === item.name}
                    onClick={() => void replace({ ...item, name: trimmed })}
                  >
                    {text.rename}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    kind="primary"
                    disabled={!valid || prefs.views.length >= 100}
                    onClick={() =>
                      void replace(snapshot(settings, filter, trimmed, crypto.randomUUID()))
                    }
                  >
                    {o.saveView}
                  </Button>
                )}
              </div>
              {conflict && (
                <span role="alert" className="am">
                  {o.duplicate}
                </span>
              )}
              {item && (
                <div className="f">
                  <Button
                    size="sm"
                    onClick={() => void replace(snapshot(settings, filter, item.name, item.id))}
                  >
                    {o.update}
                  </Button>
                  <Button size="sm" onClick={() => void replace()}>
                    {o.remove}
                  </Button>
                </div>
              )}
              <div>
                {prefs.views.map((v) => (
                  <div key={v.id} className="f">
                    <button type="button" className="mi el" onClick={() => void chooseView(v)}>
                      {v.name}
                    </button>
                    <IconButton
                      size="sm"
                      label={text.manage + v.name}
                      icon="more"
                      aria-pressed={selected === v.id}
                      onClick={() => edit(v)}
                    />
                  </div>
                ))}
              </div>
            </>
          ) : tab === "behavior" ? (
            <>
              {group(
                o.startIn,
                <select
                  className="fld"
                  value={prefs.startIn}
                  aria-label={o.startIn}
                  onChange={(e) => void change({ startIn: e.target.value as Organizer["startIn"] })}
                >
                  {(["recent", "choose", "scratch"] as const).map((v) => (
                    <option key={v} value={v}>
                      {v === "recent" ? o.lastProject : o[v]}
                    </option>
                  ))}
                </select>,
              )}
              {group(
                o.afterSend,
                <select
                  className="fld"
                  value={prefs.afterSend}
                  aria-label={o.afterSend}
                  onChange={(e) =>
                    void change({ afterSend: e.target.value as Organizer["afterSend"] })
                  }
                >
                  {(["stay", "next", "new"] as const).map((v) => (
                    <option key={v} value={v}>
                      {o[v]}
                    </option>
                  ))}
                </select>,
              )}
              {(["keepLinked", "settleMerged"] as const).map((key) => (
                <div key={key}>
                  {group(
                    o[key],
                    <Toggle
                      label={o[key]}
                      checked={prefs[key]}
                      onChange={(value) =>
                        void change({
                          [key]: value,
                          ...(value && {
                            [key === "keepLinked" ? "settleMerged" : "keepLinked"]: false,
                          }),
                        })
                      }
                    />,
                  )}
                </div>
              ))}
              <b>{o.proactive}</b>
              <List name="proactive" {...{ prefs, change }} />
              <b>{o.inMain}</b>
              <List name="inMain" {...{ prefs, change }} />
            </>
          ) : (
            <>
              <List name={tab} {...{ prefs, change }} />
              {tab === "row" && (
                <>
                  {group(
                    o.multiline,
                    <Toggle
                      label={o.multiline}
                      checked={prefs.multiline}
                      onChange={(multiline) => void change({ multiline })}
                    />,
                  )}
                  {!prefs.row && !prefs.suggestedRow && (
                    <Button
                      size="sm"
                      onClick={() => {
                        if (recommended) void change({ suggestedRow: recommended });
                        else toast(o.rowHint);
                      }}
                    >
                      {o.applySuggestion}
                    </Button>
                  )}
                </>
              )}
              <Button
                size="sm"
                onClick={() =>
                  void change({
                    [tab]: defaults[tab],
                    ...(tab === "row" && { multiline: true, suggestedRow: undefined }),
                  })
                }
              >
                {o.reset}
              </Button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}
