import type { BlankValues, Tool } from "@olivercode/contracts";
import { effectiveSettings, limitPermission } from "@olivercode/contracts";
import { useRef, useState } from "react";
import { agentIcon, agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { AgentMenu, usable } from "../../composer/Choices.tsx";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../../kit/overlay.tsx";
import { openFromTool } from "../auto/model.ts";
import { text as autoText } from "../auto/text.ts";
import { pickers, startTool } from "./actions.ts";
import { useOperation } from "./common.tsx";
import { basename, previewPrompts } from "./model.ts";
import { permissions, t } from "./text.ts";

export function ToolActions({
  tool,
  values,
  folder,
  choose,
}: {
  tool: Tool;
  values: BlankValues;
  folder?: string;
  choose: (folder: string) => void;
}) {
  const client = useClient();
  const toast = useToast();
  const { settings, permissionCeiling } = useSettings();
  const projects = useApp((s) => s.projects);
  const agents = useApp((s) => s.agents);
  const [menu, setMenu] = useState<Anchor>();
  const [trust, setTrust] = useState(false);
  const { busy, run } = useOperation();
  const trigger = useRef<HTMLButtonElement>(null);
  const { defaults } = tool.manifest;
  const [picked, setPicked] = useState<string>();
  const [choosing, setChoosing] = useState<Anchor>();
  // A tool only suggests an AI: fall back to one this computer can run. An account
  // chosen by the user, here or as the default, is never swapped for another.
  const ready = (id?: string) => {
    const status = id && agents.get(id)?.status;
    return !!status && usable(status);
  };
  const prefs = effectiveSettings(settings, folder ?? undefined);
  const suggested = defaults.agentId;
  const account = suggested && /^(custom|instance)-/.test(suggested);
  const agentId =
    picked ??
    (prefs.sources.agentId === "project" ? prefs.agentId : undefined) ??
    (account || ready(suggested) ? suggested : undefined) ??
    settings.newTask.agentId ??
    [...agents.keys()].find(ready) ??
    "codex";
  const permission = limitPermission(
    limitPermission(defaults.permission ?? prefs.permission, prefs.permission),
    permissionCeiling,
  );
  function start(confirmed = false) {
    const { text, missing, error } = previewPrompts(tool.manifest, values);
    if (error) return toast(error);
    if (missing.length) {
      toast(t.missing(missing));
      return;
    }
    if (!text) {
      toast(t.noPrompt);
      return;
    }
    if (!folder) {
      if (trigger.current) setMenu(anchorOf(trigger.current));
      return;
    }
    if (agents.size && !ready(agentId)) {
      toast(t.noAgent);
      return;
    }
    if (!confirmed && !projects.get(folder)?.trusted) {
      setTrust(true);
      return;
    }
    setTrust(false);
    void run(async () => {
      const created = await startTool(
        client,
        {
          tool,
          values,
          projectDir: folder,
          agentId,
          permission,
          modelId: prefs.agentId === agentId ? prefs.modelId : undefined,
          copy: prefs.place === "copy",
        },
        confirmed,
        () => toast(t.openFailed),
      );
      if (!created) toast(t.taskFailed);
    }, t.taskFailed);
  }
  function put() {
    const { text, error } = previewPrompts(tool.manifest, values);
    if (error) return toast(error);
    if (!text) {
      toast(t.noPrompt);
      return;
    }
    go({ page: "new", text, projectDir: folder });
  }
  return (
    <div className="tools-actions">
      <div className="f tools-context">
        <button
          type="button"
          ref={trigger}
          className="pl"
          title={folder ?? t.pickFolder}
          aria-expanded={!!menu}
          disabled={busy}
          onClick={(e) => setMenu(anchorOf(e.currentTarget))}
        >
          <Icon name="folder" size="s" />
          <span className="el">{folder ? basename(folder) : t.pickFolder}</span>
          <Icon name="cd" size="xs" />
        </button>
        <button
          type="button"
          className="pl"
          title={t.chooseAgent}
          aria-expanded={!!choosing}
          disabled={busy}
          onClick={(e) => setChoosing(anchorOf(e.currentTarget))}
        >
          <Icon name={agentIcon(agentId)} size="s" />
          <span className="el">{agentName(agentId)}</span>
          <Icon name="cd" size="xs" />
        </button>
        <span className="pl">
          <Icon name="shield" size="s" />
          {permissions[permission]}
        </span>
      </div>
      <div className="f tools-go">
        <Button size="lg" disabled={busy} onClick={put}>
          {t.put}
        </Button>
        <Button
          size="lg"
          disabled={busy}
          onClick={() => openFromTool(tool.toolId, { values, projectDir: folder, agentId })}
        >
          <Icon name="clock" size="s" />
          {autoText.schedule}
        </Button>
        <Button size="lg" kind="primary" disabled={busy} onClick={() => start()}>
          {busy ? (
            <>
              <Spinner />
              {t.running}
            </>
          ) : (
            t.start
          )}
        </Button>
      </div>
      {choosing && (
        <Popover
          label={t.chooseAgent}
          width={260}
          anchor={choosing}
          onClose={() => setChoosing(undefined)}
        >
          <AgentMenu
            agentId={agentId}
            mode={settings.quotaDisplay}
            onChoose={(id) => {
              setChoosing(undefined);
              setPicked(id);
            }}
          />
        </Popover>
      )}
      {menu && (
        <Popover label={t.pickFolder} width={300} anchor={menu} onClose={() => setMenu(undefined)}>
          {[...projects.values()].map((p) => (
            <button
              className="mi"
              key={p.projectDir}
              type="button"
              title={p.projectDir}
              onClick={() => {
                setMenu(undefined);
                choose(p.projectDir);
              }}
            >
              <Icon name="folder" size="s" />
              <span className="el">{p.projectDir}</span>
              {folder === p.projectDir && <Icon name="check" />}
            </button>
          ))}
          <button
            className="mi"
            type="button"
            onClick={() => {
              setMenu(undefined);
              void run(async () => {
                const { path } = await pickers(client).pickFolder({});
                if (path) choose(path);
              });
            }}
          >
            <Icon name="plus" size="s" />
            {t.newFolder}
          </button>
        </Popover>
      )}
      {trust && (
        <Sheet label={t.trust} className="tools-sheet" onClose={() => setTrust(false)}>
          <h3>{t.trust}</h3>
          <p>{t.trustBody}</p>
          <div className="path">{folder}</div>
          <div className="bs">
            <Button onClick={() => setTrust(false)}>{t.cancel}</Button>
            <Button kind="primary" onClick={() => start(true)}>
              {t.trustYes}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
