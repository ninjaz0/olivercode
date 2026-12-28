import { type AppClient, effectiveSettings, type TaskSettings } from "@olivercode/contracts";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../../kit/overlay.tsx";
import { settingsPatch } from "../../pages/settings/project/model.ts";
import { visible } from "../../pages/task/schema.ts";
import { useClient } from "../client.tsx";
import { folderName } from "../list.ts";
import { o } from "../organize/text.ts";
import { go, type Route, useRoute } from "../route.ts";
import { useSettings } from "../settings.tsx";
import { composing } from "../shared.tsx";
import { useApp } from "../store.ts";
import { alongside } from "./companion.ts";
import {
  activate,
  type Close,
  close,
  destination,
  duplicate,
  follow,
  fullPath,
  initial,
  keep,
  reopen,
  select,
  step,
  type Tab,
  type Tabs,
} from "./model.ts";
import type { TabKeys } from "./navigation.ts";
import { t } from "./text.ts";
import "./style.css";

// The window can leave the task area for settings or the board. Only retain
// working views for this client, never write project paths or aliases to disk.
const windows = new WeakMap<AppClient, Tabs>();
const clean = (s: string) => visible(s).replace(/[\n\t]/g, " ");
function Rename({
  value,
  save,
  cancel,
}: {
  value: string;
  save: (name: string) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState(value);
  return (
    <Sheet label={t.rename} width={400} onClose={cancel}>
      <h3>{t.rename}</h3>
      <p>{t.onlyTab}</p>
      <input
        className="fld"
        aria-label={t.rename}
        value={name}
        maxLength={80}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !composing(e.nativeEvent)) {
            e.preventDefault();
            save(name);
          }
        }}
      />
      <div className="bs">
        <Button onClick={cancel}>{t.cancel}</Button>
        <Button kind="primary" onClick={() => save(name)}>
          {t.commit}
        </Button>
      </div>
    </Sheet>
  );
}

export default function TabBar({ ref, mac }: { ref: Ref<TabKeys>; mac: boolean }) {
  const client = useClient();
  const toast = useToast();
  const route = useRoute();
  const tasks = useApp((s) => s.tasks);
  const { settings, update } = useSettings();
  const [state, setState] = useState(() => follow(windows.get(client) ?? initial, route, tasks));
  const pending = useRef<{ route: Route; state: Tabs }>(undefined);
  const strip = useRef<HTMLDivElement>(null);
  const [menu, open] = useState<{ anchor: Anchor; id?: number }>();
  const [edit, rename] = useState<number>();
  const { items, active, selected } = state;
  const context = items.find((tab) => tab.id === menu?.id);
  const editing = items.find((tab) => tab.id === edit);
  const current = items.find((tab) => tab.id === active);
  const name = (tab: Tab) =>
    clean(
      tab.name || (tab.path ? folderName(tab.path) : tasks.get(tab.taskId)?.title) || t.unnamed,
    );
  const project = (tab: Tab) => clean(folderName(tab.projectDir));

  useLayoutEffect(() => {
    const intent = pending.current;
    const next = intent?.route === route ? intent.state : undefined;
    if (next) pending.current = undefined;
    setState((before) => follow(next ?? before, route, tasks));
  }, [route, tasks]);
  useLayoutEffect(() => {
    windows.set(client, state);
  }, [client, state]);
  useLayoutEffect(() => {
    if (active === undefined) return;
    strip.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  // The current editor can veto navigation. Never close or insert a tab until
  // the router has committed the exact route we requested.
  function navigate(next: Tabs) {
    const tab = next.items.find((t) => t.id === next.active);
    const route = destination(tab);
    pending.current = { route, state: next };
    go(route);
  }
  const switchTo = (tab: Tab) => navigate(activate(state, tab.id));
  function remove(tab: Tab, what: Close) {
    const next = close(state, tab.id, what);
    if (active === next.active) setState(next);
    else navigate(next);
  }
  function restore() {
    const next = reopen(state, tasks);
    if (!next) return false;
    navigate(next);
    return true;
  }
  useImperativeHandle(ref, () => ({
    reopen: restore,
    cycle(reverse) {
      const next = step(state, reverse);
      if (!next) return false;
      switchTo(next);
      return true;
    },
  }));
  const quiet = (tab: Tab) =>
    effectiveSettings(settings, tab.projectDir, tab.taskId).noticePolicy === "off";
  const beforeMute = useRef(new Map<string, Pick<TaskSettings, "projectDir" | "noticePolicy">>());
  async function toggleMute({ taskId, projectDir: dir }: Tab) {
    const current = effectiveSettings(settings, dir, taskId);
    const old = beforeMute.current.get(taskId);
    const unmute = current.noticePolicy === "off";
    const restored = old?.projectDir === dir ? old.noticePolicy : undefined;
    const noticePolicy = unmute
      ? (restored ??
        (effectiveSettings(settings, dir).noticePolicy === "off" ? "normal" : undefined))
      : "off";
    try {
      await update(settingsPatch(settings, { dir, taskId }, { noticePolicy }));
      if (unmute) beforeMute.current.delete(taskId);
      else
        beforeMute.current.set(taskId, {
          projectDir: dir,
          noticePolicy: current.sources.noticePolicy === "task" ? current.noticePolicy : undefined,
        });
    } catch {
      toast(t.saveFailed);
    }
  }
  function action(label: string, run: () => void, icon?: IconName, disabled = false) {
    return (
      <button
        type="button"
        className="mi"
        disabled={disabled}
        onClick={() => {
          open(undefined);
          run();
        }}
      >
        {icon && <Icon name={icon} size="s" />}
        {label}
      </button>
    );
  }

  return (
    <nav className="oc-tabs" aria-label={t.tabs}>
      <div
        className="oc-tab-strip"
        role="tablist"
        aria-label={t.tabs}
        aria-multiselectable="true"
        ref={strip}
        onWheel={(e) => {
          const el = e.currentTarget;
          if (el.scrollWidth > el.clientWidth && !e.deltaX) el.scrollLeft += e.deltaY;
        }}
      >
        {items.map((tab, index) => {
          const active = tab.id === state.active;
          const selected = state.selected.includes(tab.id);
          const muted = quiet(tab);
          const label = name(tab);
          return (
            <div
              key={tab.id}
              className={cx(
                "oc-tab",
                active && "on",
                selected && "chosen",
                tab.temporary && "preview",
              )}
            >
              <button
                role="tab"
                type="button"
                className="oc-tab-name"
                aria-current={active ? "page" : undefined}
                aria-selected={selected}
                title={[label, clean(fullPath(tab)), tab.temporary && t.preview, muted && t.muted]
                  .filter(Boolean)
                  .join("\n")}
                tabIndex={active || (!current && index === 0) ? 0 : -1}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey)
                    setState(select(state, tab.id, e.shiftKey));
                  else switchTo(tab);
                }}
                onDoubleClick={() => setState((s) => keep(s, tab))}
                onAuxClick={(e) => {
                  if (e.button === 1) remove(tab, "one");
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  open({ id: tab.id, anchor: anchorOf(e.currentTarget) });
                }}
                onKeyDown={(e) => {
                  if (composing(e.nativeEvent)) return;
                  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
                    const next =
                      e.key === "Home"
                        ? items[0]
                        : e.key === "End"
                          ? items.at(-1)
                          : step({ ...state, active: tab.id }, e.key === "ArrowLeft");
                    if (!next) return;
                    strip.current
                      ?.querySelectorAll<HTMLElement>('[role="tab"]')
                      [items.indexOf(next)]?.focus();
                    if (e.shiftKey) setState(select(state, next.id, true));
                    else switchTo(next);
                  } else if (e.key === "Delete") remove(tab, "selected");
                  else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
                    open({ id: tab.id, anchor: anchorOf(e.currentTarget) });
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <Icon name={tab.path ? "file" : "msg"} size="s" />
                <span className="oc-tab-title">
                  <bdi className="el">{label}</bdi>
                  <bdi className="el">{project(tab)}</bdi>
                </span>
                {muted && (
                  <span className="oc-tab-muted" role="img" aria-label={t.muted}>
                    <Icon name="bell" size="xs" />
                  </span>
                )}
              </button>
              {tab.temporary && (
                <IconButton
                  label={t.keep}
                  size="sm"
                  icon="pin"
                  onClick={() => setState(keep(state, tab))}
                />
              )}
              <IconButton
                label={`${t.close} · ${label}`}
                className="oc-tab-close"
                size="sm"
                icon="x"
                onClick={() => remove(tab, "one")}
              />
            </div>
          );
        })}
      </div>
      {!!state.closed?.length && <IconButton label={o.reopenTab} icon="undo" onClick={restore} />}
      {!items.length && <span className="oc-tab-empty k2 el">{t.empty}</span>}
      <IconButton label={t.new} icon="plus" onClick={() => go({ page: "new" })} />
      <span className="sp" />
      {!!items.length && (
        <IconButton
          label={t.choose}
          icon="cd"
          onClick={(e) => open({ anchor: anchorOf(e.currentTarget) })}
        />
      )}
      {(current ?? items[0]) && (
        <IconButton
          label={t.menu}
          icon="more"
          onClick={(e) =>
            open({ id: (current ?? items[0])?.id, anchor: anchorOf(e.currentTarget) })
          }
        />
      )}
      {menu && (
        <Popover
          anchor={menu.anchor}
          width={260}
          label={context ? t.menu : t.choose}
          align={context && menu.anchor.left < innerWidth / 2 ? "start" : "end"}
          onClose={() => open(undefined)}
        >
          {context ? (
            <div className="oc-tab-menu">
              <bdi className="gh el">{name(context)}</bdi>
              {context.temporary && action(t.keep, () => setState(keep(state, context)), "pin")}
              {action(t.rename, () => rename(context.id), "pen")}
              {action(
                t.copy,
                () =>
                  void navigator.clipboard.writeText(fullPath(context)).then(
                    () => toast(t.copied),
                    () => toast(t.failed),
                  ),
                "copy",
              )}
              {route.page === "task" &&
                route.taskId !== context.taskId &&
                action(o.alongside, () => alongside(context.taskId), "c2")}
              {action(t.duplicate, () => navigate(duplicate(state, context)), "c2")}
              {action(quiet(context) ? t.unmute : t.mute, () => void toggleMute(context), "bell")}
              <div className="sep" />
              {action(t.selected(selected.includes(context.id) ? selected.length : 1), () =>
                remove(context, "selected"),
              )}
              {action(t.others, () => remove(context, "others"), undefined, items.length === 1)}
              {action(t.right, () => remove(context, "right"), undefined, context === items.at(-1))}
              {action(t.all, () => remove(context, "all"))}
              <small className="k2">{t.help(mac)}</small>
            </div>
          ) : (
            items.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className="mi"
                onClick={() => {
                  open(undefined);
                  switchTo(tab);
                }}
              >
                <Icon name={tab.path ? "file" : "msg"} size="s" />
                <bdi className="el">{name(tab)}</bdi>
                <span className="v el">{project(tab)}</span>
                {tab.id === active && <Icon name="check" size="s" />}
              </button>
            ))
          )}
        </Popover>
      )}
      {editing && (
        <Rename
          value={name(editing)}
          cancel={() => rename(undefined)}
          save={(value) => {
            setState(keep(state, editing, clean(value)));
            rename(undefined);
          }}
        />
      )}
    </nav>
  );
}
