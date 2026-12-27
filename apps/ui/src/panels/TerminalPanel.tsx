import type { ProjectAction, Task, TerminalInfo } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../app/client.tsx";
import { go } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { useApp } from "../app/store.ts";
import { visiblePath } from "../diff/display.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../kit/overlay.tsx";
import { Console } from "./TerminalPanel/Console.tsx";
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
  return <Terminals key={props.task.taskId} {...props} peek={false} />;
}
export function TerminalPeek(props: TerminalPanelProps) {
  return <Terminals key={props.task.taskId} {...props} peek />;
}
const selected = new Map<string, string>();
function Terminals({ task, peek, onExpand, onPreview }: TerminalPanelProps & { peek: boolean }) {
  const { terminal } = useClient();
  const { settings } = useSettings();
  const toast = useToast();
  const { sessions, error, reload } = useTerminals(task);
  const { taskId, workDir: projectDir } = task;
  const actions = useApp((s) => s.projects.get(task.projectDir)?.actions);
  const choices = actions?.length ? actions : !window.olivercode ? t.exampleActions : [];
  const [active, setActive] = useState(() => selected.get(taskId));
  const [second, setSecond] = useState<string>();
  const [split, setSplit] = useState(
    () => !window.olivercode && new URLSearchParams(location.search).get("scene") === "tsplit",
  );
  const [menu, setMenu] = useState<Anchor>();
  const [confirm, setConfirm] = useState<TerminalInfo>();
  const [busy, setBusy] = useState(false);
  const current = sessions?.find((s) => s.terminalId === active) ?? sessions?.[0];
  const other =
    split && !peek
      ? (sessions?.find((s) => s.terminalId === second && s !== current) ??
        sessions?.find((s) => s !== current))
      : undefined;
  const url = current && previewAddress([current]);
  const expand = () => (onExpand ? onExpand() : go({ page: "task", taskId, panel: "terminal" }));
  const preview = (where?: string) =>
    onPreview ? onPreview(where) : go({ page: "task", taskId, panel: "web", path: where });
  function choose(id: string) {
    if (current && other?.terminalId === id) setSecond(current.terminalId);
    selected.set(taskId, id);
    setActive(id);
  }
  async function create(action?: ProjectAction, beside = false) {
    if (busy) return;
    setMenu(undefined);
    const command = action?.command;
    if (command && /[\r\n]/.test(command)) {
      toast(t.multiline);
      return;
    }
    setBusy(true);
    try {
      const terminalId = crypto.randomUUID();
      let n = (sessions?.length ?? 0) + 1;
      while (sessions?.some((s) => s.title === `${t.name} ${n}`)) n++;
      const title = command ?? (n === 1 ? t.name : `${t.name} ${n}`);
      await terminal.create({ terminalId, taskId, projectDir, title, command, cols: 80, rows: 24 });
      if (beside) {
        setSecond(terminalId);
        setSplit(true);
      } else choose(terminalId);
      if (action?.openPreview) preview();
      else if (peek) expand();
    } catch {
      toast(t.startError);
    } finally {
      setBusy(false);
    }
  }
  async function close(info: TerminalInfo) {
    if (busy) return;
    setBusy(true);
    try {
      await terminal.close({ terminalId: info.terminalId });
      setConfirm(undefined);
      if (other) choose(other.terminalId);
      setSplit(false);
    } catch {
      toast(t.closeError);
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    if (!current || busy) return;
    setBusy(true);
    try {
      await terminal.input({ terminalId: current.terminalId, data: "\x03" });
    } catch {
      toast(t.stopError);
    } finally {
      setBusy(false);
    }
  }
  function toggle() {
    if (other) setSplit(false);
    else if ((sessions?.length ?? 0) > 1) {
      setSplit(true);
      setSecond(sessions?.find((s) => s !== current)?.terminalId);
    } else void create(undefined, true);
  }
  const tools = (
    <IconButton
      label={t.actions}
      icon="cr"
      size="sm"
      disabled={busy}
      onClick={(e) => setMenu(anchorOf(e.currentTarget))}
    />
  );
  const toolbar = peek ? (
    <div className="ph">
      <b>{t.name}</b>
      {url && (
        <>
          <span className="live" />
          <button type="button" className="el" title={t.view} onClick={() => preview(url)}>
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
      <div className="term-tabs">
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
              {!s.running && t.exit}
            </button>
          </span>
        ))}
      </div>
      <IconButton
        icon="plus"
        size="sm"
        label={t.add}
        disabled={busy}
        onClick={() => void create()}
      />
      <span className="sp" />
      {busy && <Spinner />}
      {tools}
      {current && (
        <>
          <IconButton
            icon="c2"
            size="sm"
            aria-pressed={!!other}
            label={other ? t.join : t.split}
            disabled={busy}
            onClick={toggle}
          />
          {url && (
            <Button size="sm" disabled={busy} onClick={() => void stop()}>
              <Icon name="stop" size="xs" />
              {t.stop}
            </Button>
          )}
          <IconButton
            icon="x"
            label={t.close}
            size="sm"
            disabled={busy}
            onClick={() => {
              if (current.running && settings.confirmCloseTerminal) setConfirm(current);
              else void close(current);
            }}
          />
        </>
      )}
    </div>
  );
  const panes = current ? [current, ...(other ? [other] : [])] : [];
  if (other && sessions) panes.sort((a, b) => sessions.indexOf(a) - sessions.indexOf(b));
  return (
    <div className={peek ? "pn dk term-peek" : "term-panel"}>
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
            className="term-prompt"
            type="button"
            title={t.add}
            aria-label={t.add}
            disabled={busy}
            onClick={() => void create()}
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
          <Button size="sm" disabled={busy} onClick={() => void create()}>
            {t.add}
          </Button>
        </Empty>
      ) : (
        <div className="term-panes">
          {panes.map((s) => (
            <Console
              key={s.terminalId}
              info={s}
              peek={peek}
              activate={() => choose(s.terminalId)}
            />
          ))}
        </div>
      )}
      {menu && (
        <Popover
          label={t.actions}
          anchor={menu}
          align="end"
          width={288}
          onClose={() => setMenu(undefined)}
        >
          <div className="lab">{t.actions}</div>
          {choices.map((action) => (
            <button
              type="button"
              key={action.actionId}
              className="mi term-action"
              onClick={() => void create(action)}
            >
              <Icon name="cr" size="s" />
              <span className="el">{action.name}</span>
              <bdi className="v m">{action.command}</bdi>
            </button>
          ))}
          <button
            type="button"
            className="mi"
            onClick={() => {
              setMenu(undefined);
              go({ page: "settings", section: "proj" });
            }}
          >
            <Icon name="plus" size="s" />
            {t.addAction}
          </button>
        </Popover>
      )}
      {confirm && (
        <Sheet label={t.confirm} onClose={() => setConfirm(undefined)}>
          <h3>{t.confirm}</h3>
          <p>{t.warning}</p>
          <div className="path m el">{confirm.title}</div>
          <div className="bs">
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>
              {t.cancel}
            </Button>
            <Button kind="danger" disabled={busy} onClick={() => void close(confirm)}>
              {busy ? <Spinner /> : t.close}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
