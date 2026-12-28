import type { ActionPlan, ProjectAction, ShellId, Task, TerminalInfo } from "@olivercode/contracts";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { go } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { composing, MenuItems, useOperation } from "../app/shared.tsx";
import { visiblePath } from "../diff/display.ts";
import { Button, Empty, Icon, IconButton, Key, Spinner } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { type Anchor, anchorOf, hasLayer, Popover, Sheet } from "../kit/overlay.tsx";
import { type ShortcutId, termActions } from "../shortcuts/table.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { ApproveAction, ManageActions, useActions } from "./TerminalPanel/Actions.tsx";
import { Console, type ConsoleHandle, type Control } from "./TerminalPanel/Console.tsx";
import { History, Programs, Services, serviceList } from "./TerminalPanel/Details.tsx";
import { useTerminals } from "./TerminalPanel/sessions.ts";
import { t } from "./TerminalPanel/text.ts";
import { previewAddress } from "./WebPanel/address.ts";
import "./TerminalPanel/style.css";

export interface TerminalPanelProps {
  task: Task;
  path?: string;
  onExpand?: () => void;
  onPreview?: (url?: string) => void;
}
export function TerminalPanel(props: TerminalPanelProps) {
  return (
    <Terminals
      key={JSON.stringify([props.task.taskId, props.task.workDir])}
      {...props}
      peek={false}
    />
  );
}
export function TerminalPeek(props: TerminalPanelProps) {
  return (
    <Terminals key={JSON.stringify([props.task.taskId, props.task.workDir])} {...props} peek />
  );
}
type Split = "columns" | "rows";
type Layout = { active?: string; second?: string; split?: Split };
type Layer = "shells" | "history" | "services" | "imports" | "new" | "list";
const layouts = new Map<string, Layout>();
const size = { cols: 80, rows: 24 };
function Terminals({ task, peek, onExpand, onPreview }: TerminalPanelProps & { peek: boolean }) {
  const { terminal } = useClient();
  const keys = useKeys();
  const { settings } = useSettings();
  const { sessions, error, reload } = useTerminals(task);
  const { taskId, workDir: projectDir } = task;
  const { choices } = useActions(task);
  const [layout, setLayout] = useState<Layout>(
    () =>
      layouts.get(taskId) ?? {
        split:
          !window.olivercode && new URLSearchParams(location.search).get("scene") === "tsplit"
            ? "columns"
            : undefined,
      },
  );
  const [menu, setMenu] = useState<{ anchor: Anchor; actions: boolean }>();
  const [layer, setLayer] = useState<Layer>();
  const [confirm, setConfirm] = useState<TerminalInfo>();
  const [plan, setPlan] = useState<ActionPlan>();
  const [waiting, setWaiting] = useState<string>();
  const { run, busy } = useOperation();
  const consoles = useRef(new Map<string, ConsoleHandle>());
  const tabs = useRef<HTMLDivElement>(null);
  const current = sessions?.find((s) => s.terminalId === layout.active) ?? sessions?.[0];
  const other =
    layout.split && !peek
      ? (sessions?.find((s) => s.terminalId === layout.second && s !== current) ??
        sessions?.find((s) => s !== current))
      : undefined;
  const rows = serviceList(sessions);
  const url = current && previewAddress([current]);
  const expand = () => (onExpand ? onExpand() : go({ page: "task", taskId, panel: "terminal" }));
  const preview = useCallback(
    (where?: string) =>
      onPreview ? onPreview(where) : go({ page: "task", taskId, panel: "web", path: where }),
    [onPreview, taskId],
  );
  const closeLayer = () => setLayer(undefined);
  const show = (view: Layer) => {
    setMenu(undefined);
    setLayer(view);
  };
  const closeMenu = () => setMenu(undefined);
  function remember(next: Layout) {
    layouts.set(taskId, next);
    if (layouts.size > 128) layouts.delete(layouts.keys().next().value ?? "");
    setLayout(next);
  }
  function choose(id: string) {
    remember({
      ...layout,
      active: id,
      second: other?.terminalId === id ? current?.terminalId : layout.second,
    });
  }
  const active = current?.terminalId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active tab visible when switching by keyboard
  useEffect(() => {
    tabs.current
      ?.querySelector("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  useEffect(() => {
    if (!waiting) return;
    const session = sessions?.find((s) => s.terminalId === waiting);
    const page = session?.services?.find((s) => s.owned && s.state === "listening" && s.url);
    if (page?.url) {
      setWaiting(undefined);
      preview(page.url);
    } else if (session && !session.running) setWaiting(undefined);
  }, [sessions, waiting, preview]);
  function create(shellId?: ShellId, split?: Split) {
    closeMenu();
    closeLayer();
    void run(async () => {
      const terminalId = crypto.randomUUID();
      let n = (sessions?.length ?? 0) + 1;
      while (sessions?.some((s) => s.title === `${t.name} ${n}`)) n++;
      const title = shellId ? t.shellNames[shellId] : n === 1 ? t.name : `${t.name} ${n}`;
      await terminal.create({ terminalId, taskId, projectDir, title, shellId, ...size });
      if (split) remember({ split, active, second: terminalId });
      else choose(terminalId);
      if (peek) expand();
    }, t.startError);
  }
  async function perform(plan: ActionPlan) {
    const terminalId = crypto.randomUUID();
    setPlan(undefined);
    await terminal.runAction({ terminalId, planId: plan.planId, ...size });
    choose(terminalId);
    if (plan.action.openPreview) setWaiting(terminalId);
    if (peek && !plan.action.openPreview) expand();
  }
  function action(a: ProjectAction) {
    closeMenu();
    const existing = sessions?.find((s) => s.actionId === a.actionId && s.running);
    if (existing) {
      choose(existing.terminalId);
      if (peek) expand();
      return;
    }
    void run(async () => {
      const request = await terminal.planAction({ taskId, projectDir, actionId: a.actionId });
      if (request.workDir !== projectDir || request.action.command !== a.command) throw new Error();
      if (request.action.source || a.source) setPlan(request);
      else await perform(request);
    }, t.stale);
  }
  function close(info: TerminalInfo) {
    void run(async () => {
      await terminal.close({ terminalId: info.terminalId, instance: info.instance });
      setConfirm(undefined);
      remember({ active: other?.terminalId });
    }, t.closeError);
  }
  function requestClose() {
    if (!current) return;
    if (current.running && settings.confirmCloseTerminal) setConfirm(current);
    else close(current);
  }
  function split(direction: Split) {
    closeMenu();
    if (other && layout.split === direction) remember({ active });
    else if ((sessions?.length ?? 0) > 1)
      remember({
        split: direction,
        active,
        second: other?.terminalId ?? sessions?.find((s) => s !== current)?.terminalId,
      });
    else create(undefined, direction);
  }
  function step(delta: number) {
    closeMenu();
    if (!current || !sessions?.length) return;
    const next = sessions[(sessions.indexOf(current) + delta + sessions.length) % sessions.length];
    if (next) choose(next.terminalId);
  }
  function control(op: Control) {
    closeMenu();
    if (current) consoles.current.get(current.terminalId)?.run(op);
  }
  function key(e: KeyboardEvent) {
    if (composing(e.nativeEvent) || e.repeat || busy || peek || e.defaultPrevented) return;
    if (
      menu?.actions &&
      /^[1-9]$/.test(e.key) &&
      !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
    ) {
      const a = choices[Number(e.key) - 1];
      if (a) action(a);
    } else if (hasLayer()) return;
    else {
      const match = (id: ShortcutId) => keys.match(e.nativeEvent, id);
      if (match("termNew")) create();
      else if (match("termClose")) requestClose();
      else if (match("termSplit")) split("columns");
      else if (match("termVertical")) split("rows");
      else if (match("termPrev")) step(-1);
      else if (match("termNext")) step(1);
      else if (match("termFind")) control("find");
      else if (match("termPageUp")) control("pageUp");
      else if (match("termPageDown")) control("pageDown");
      else if (match("termTop")) control("top");
      else if (match("termBottom")) control("bottom");
      else {
        const index = termActions.findIndex(match);
        if (index === -1) return;
        const choice = choices[index];
        if (choice) action(choice);
      }
    }
    e.preventDefault();
    e.stopPropagation();
  }
  const keyHint = (label: string, id: ShortcutId) =>
    keys.map[id] ? `${label} · ${keys.keys(id).join(" ")}` : label;
  const tools = (
    <Button
      size="sm"
      className="term-choices"
      aria-label={t.actions}
      title={t.actions}
      disabled={busy}
      onClick={(e) => setMenu({ anchor: anchorOf(e.currentTarget), actions: true })}
    >
      <Icon name="term" size="s" />
      {!peek && <span>{t.actions}</span>}
    </Button>
  );
  const toolbar = peek ? (
    <div className="ph">
      <b>{t.name}</b>
      {url && (
        <>
          <span className="live" />
          <button type="button" className="el" title={url} onClick={() => show("services")}>
            {new URL(url).host}
          </button>
        </>
      )}
      <span className="sp" />
      {tools}
      <IconButton icon="grow" label={t.expand} size="sm" onClick={expand} />
    </div>
  ) : (
    <div className="tl term-tools">
      <div className="term-tabs" ref={tabs}>
        {sessions?.map((s) => (
          <span className="seg sm" key={s.terminalId}>
            <button
              type="button"
              title={s.title}
              aria-pressed={s === current}
              onClick={() => choose(s.terminalId)}
            >
              <bdi className="el">{s.title}</bdi>
              {s.urls.length > 0 && <span className="live" title={t.running} />}
              {!s.running && <span className="term-exit">{t.exit}</span>}
            </button>
          </span>
        ))}
      </div>
      <IconButton
        icon="plus"
        size="sm"
        label={t.add}
        title={keyHint(t.add, "termNew")}
        disabled={busy}
        onClick={() => create()}
      />
      <IconButton
        icon="cd"
        size="sm"
        label={t.shells}
        disabled={busy}
        onClick={() => show("shells")}
      />
      <span className="sp" />
      {busy ? <Spinner /> : tools}
      {current && (
        <>
          <IconButton
            icon="c2"
            size="sm"
            aria-pressed={!!other}
            label={other ? t.join : t.split}
            disabled={busy}
            onClick={() => split(other && layout.split ? layout.split : "columns")}
          />
          <IconButton
            icon="search"
            size="sm"
            label={t.find}
            title={keyHint(t.find, "termFind")}
            onClick={() => control("find")}
          />
        </>
      )}
      <IconButton
        icon="more"
        size="sm"
        label={t.options}
        disabled={busy}
        onClick={(e) => setMenu({ anchor: anchorOf(e.currentTarget), actions: false })}
      />
      {current && (
        <IconButton
          icon="x"
          size="sm"
          label={t.close}
          title={keyHint(t.close, "termClose")}
          disabled={busy}
          onClick={requestClose}
        />
      )}
    </div>
  );
  const panes = current ? [current, ...(other ? [other] : [])] : [];
  if (other && sessions) panes.sort((a, b) => sessions.indexOf(a) - sessions.indexOf(b));
  const item = (label: string, icon: IconName, click: () => void, shortcut?: string) => (
    <button type="button" className="mi" onClick={click}>
      <Icon name={icon} size="s" />
      {label}
      {shortcut && (
        <span className="v">
          <Key>{shortcut}</Key>
        </span>
      )}
    </button>
  );
  const first = rows.find((r) => r.service.state === "listening") ?? rows[0];
  const mac = keys.mac;
  const binding = (id: ShortcutId) => keys.keys(id).join(" ");
  return (
    <div className={peek ? "pn dk term-peek" : "term-panel"} onKeyDownCapture={key}>
      {toolbar}
      {error ? (
        <Empty>
          {t.listError}
          <Button size="sm" onClick={reload}>
            {t.retry}
          </Button>
        </Empty>
      ) : !sessions ? (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      ) : !current && peek ? (
        <div className="tm m">
          <button
            type="button"
            className="term-prompt"
            title={t.add}
            aria-label={t.add}
            disabled={busy}
            onClick={() => create()}
          >
            <b>
              {projectDir.startsWith("/")
                ? `${visiblePath(projectDir.split("/").at(-1) || "/")} %`
                : `PS ${visiblePath(projectDir)}>`}
            </b>
          </button>
        </div>
      ) : !current ? (
        <Empty>
          {t.empty}
          <Button size="sm" disabled={busy} onClick={() => create()}>
            {t.add}
          </Button>
        </Empty>
      ) : (
        <div className="term-panes" data-split={other ? layout.split : undefined}>
          {panes.map((s) => (
            <Console
              key={s.terminalId}
              info={s}
              taskId={taskId}
              reload={reload}
              peek={peek}
              activate={() => choose(s.terminalId)}
              ref={(handle) => {
                if (handle) consoles.current.set(s.terminalId, handle);
                else consoles.current.delete(s.terminalId);
              }}
            />
          ))}
        </div>
      )}
      {!peek && current && (
        <div className="term-foot">
          <button
            type="button"
            className="el"
            onClick={() => show("services")}
            title={t.services}
            aria-label={t.services}
          >
            <Icon name="web" size="s" />
            <span className="el">
              {first?.service.url?.replace(/^https?:\/\//, "") ??
                (first ? t.servicePort(first.service.port) : t.services)}
            </span>
            {!!rows.length && <span className="n">{rows.length}</span>}
          </button>
          <span className="sp" />
          <button type="button" title={t.hint(mac)} onClick={() => control("quote")}>
            <Icon name="quote" size="s" />
            {t.quote}
          </button>
        </div>
      )}
      {menu && (
        <Popover
          label={menu.actions ? t.actions : t.options}
          anchor={menu.anchor}
          align="end"
          width={menu.actions ? 312 : 258}
          onClose={closeMenu}
        >
          <MenuItems label={menu.actions ? t.actions : t.options}>
            {menu.actions ? (
              <>
                <div className="lab">{t.actions}</div>
                {choices.map((a, i) => (
                  <button
                    key={a.actionId}
                    disabled={busy}
                    type="button"
                    className="mi term-action"
                    title={a.command}
                    onClick={() => action(a)}
                  >
                    <Icon size="s" name={a.icon ?? "term"} />
                    <span className="el">{a.name}</span>
                    <bdi className="v m el">{a.command}</bdi>
                    {i < 9 && <Key>{i + 1}</Key>}
                  </button>
                ))}
                <div className="sep" />
                {item(t.addAction, "plus", () => show("new"))}
                {item(t.imports, "folder", () => show("imports"))}
                {item(t.manage, "gear", () => show("list"))}
              </>
            ) : (
              <>
                {current && (
                  <>
                    {item(
                      other && layout.split === "columns" ? t.join : t.split,
                      "c2",
                      () => split("columns"),
                      binding("termSplit"),
                    )}
                    {item(
                      other && layout.split === "rows" ? t.join : t.vertical,
                      "c2",
                      () => split("rows"),
                      binding("termVertical"),
                    )}
                    {sessions && sessions.length > 1 && (
                      <>
                        {item(t.previous, "cl", () => step(-1), binding("termPrev"))}
                        {item(t.next, "cr", () => step(1), binding("termNext"))}
                      </>
                    )}
                    <div className="sep" />
                    {item(t.pageUp, "up", () => control("pageUp"), binding("termPageUp"))}
                    {item(t.pageDown, "cd", () => control("pageDown"), binding("termPageDown"))}
                    {item(t.top, "up", () => control("top"), binding("termTop"))}
                    {item(t.bottom, "cd", () => control("bottom"), binding("termBottom"))}
                    {item(t.select, "list", () => control("select"), mac ? "⌘ A" : "Ctrl A")}
                    {item(t.link, "link", () => control("link"))}
                    <div className="sep" />
                  </>
                )}
                {item(t.history, "clock", () => show("history"))}
                {item(t.services, "web", () => show("services"))}
              </>
            )}
          </MenuItems>
        </Popover>
      )}
      {confirm && (
        <Sheet label={t.confirm} onClose={() => !busy && setConfirm(undefined)}>
          <h3>{t.confirm}</h3>
          <p>{t.warning}</p>
          <div className="path m el">{confirm.title}</div>
          <div className="bs">
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>
              {t.cancel}
            </Button>
            <Button kind="danger" disabled={busy} onClick={() => close(confirm)}>
              {busy ? <Spinner /> : t.close}
            </Button>
          </div>
        </Sheet>
      )}
      {layer === "history" && <History task={task} close={closeLayer} />}
      {layer === "shells" && <Programs start={create} close={closeLayer} />}
      {layer === "services" && (
        <Services rows={rows} choose={choose} preview={preview} close={closeLayer} />
      )}
      {(layer === "list" || layer === "imports" || layer === "new") && (
        <ManageActions task={task} initial={layer} close={closeLayer} />
      )}
      {plan && (
        <ApproveAction
          plan={plan}
          close={() => setPlan(undefined)}
          busy={busy}
          run={() => void run(() => perform(plan), t.stale)}
        />
      )}
    </div>
  );
}
