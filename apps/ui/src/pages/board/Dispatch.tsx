import type { AppClient, Command, PermissionMode } from "@olivercode/contracts";
import { effectiveSettings, limitPermission } from "@olivercode/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { Confirm } from "../settings/Confirm.tsx";
import { baseName, issue } from "../settings/operations.ts";
import { permissionLabels, shared } from "../settings/text.ts";
import { useAction } from "../settings/useAction.ts";
import { PathLabel } from "../task/PathLabel.tsx";
import { AgentIcon } from "./TaskCell.tsx";
import { t } from "./text.ts";

type Create = Extract<Command, { type: "create" }>;
interface Draft {
  text: string;
  files: string[];
  folder?: string | null;
  agent?: { id: string; modelId?: string };
  permission?: PermissionMode;
  selection?: [number, number];
  retry?: Create;
}
const drafts = new WeakMap<AppClient, Draft>();
type PickMenu = "folder" | "agent" | "permissions";

export function Dispatch({
  onStarted,
  saving,
}: {
  onStarted: (taskId: string) => void;
  saving: boolean;
}) {
  const client = useClient();
  const { engine, shell } = client;
  const { settings, permissionCeiling } = useSettings();
  const { newTask } = settings;
  const keys = useKeys();
  const projects = useApp((s) => s.projects);
  const agents = useApp((s) => s.agents);
  const recentAgent = useApp((s) => {
    let latest = -1;
    let agent: string | undefined;
    for (const task of s.tasks.values()) {
      if (
        task.updatedAt > latest &&
        (!s.agents.size ||
          (s.agents.has(task.agentId) && s.agents.get(task.agentId)?.status.installed !== false))
      ) {
        latest = task.updatedAt;
        agent = task.agentId;
      }
    }
    return agent;
  });
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(() => drafts.get(client) ?? { text: "", files: [] });
  const [menu, setMenu] = useState<{ key: PickMenu; anchor: Anchor }>();
  const [confirm, setConfirm] = useState<"all" | "trust">();
  const start = useAction(client.files, t.dispatchFailed);
  const pick = useAction(shell, t.chooseFailed);
  const busy = start.busy || pick.busy;
  const available = [...agents.values()].map((a) => a.status).filter((a) => a.installed !== false);
  const folders = [...projects.values()].filter((p) => !p.missing);
  const folder =
    draft.folder === undefined
      ? (newTask.projectDir ?? folders.find((p) => p.trusted)?.projectDir)
      : draft.folder;
  const defaults = effectiveSettings(settings, folder ?? undefined);
  const agentId = draft.agent?.id ?? defaults.agentId ?? recentAgent ?? available[0]?.agentId;
  const modelId = draft.agent ? draft.agent.modelId : defaults.modelId;
  const permission = limitPermission(draft.permission ?? defaults.permission, permissionCeiling);
  const canAuto = agentId && agents.get(agentId)?.status.capabilities.autoReview;
  const model = agentId && agents.get(agentId)?.status.models.find((m) => m.id === modelId);
  const project = folder ? projects.get(folder) : undefined;
  useLayoutEffect(() => {
    const selection = drafts.get(client)?.selection;
    if (selection) input.current?.setSelectionRange(...selection);
  }, [client]);

  function change(patch: Partial<Draft>) {
    const next = {
      ...draft,
      retry: undefined,
      ...("folder" in patch &&
        patch.folder !== folder && { permission: undefined, agent: undefined }),
      ...patch,
    };
    drafts.set(client, next);
    setDraft(next);
    setMenu(undefined);
  }

  function browse() {
    setMenu(undefined);
    void pick.run(async () => {
      const { path } = await shell.pickFolder({});
      if (path) change({ folder: path });
    });
  }
  function attach() {
    void pick.run(async () => {
      const { paths } = await shell.pickFiles({ multiple: true });
      if (paths.length) change({ files: [...new Set([...draft.files, ...paths])] });
    });
  }

  function dispatch(trust = false) {
    if (busy || saving || !draft.text.trim()) return;
    if (!agentId || (agents.size && !available.some((a) => a.agentId === agentId)))
      return toast(t.agentMissing);
    if (permission === "auto" && !canAuto) return toast(shared.unavailable);
    if (folder === undefined) return toast(t.folderRequired);
    if (project?.missing || project?.recoveryPending) return toast(t.changeFolder);
    if (folder && !project?.trusted && !trust) return setConfirm("trust");
    void start.run(async () => {
      const projectDir =
        folder ??
        draft.retry?.projectDir ??
        (await client.files.makeScratch({ name: "" })).projectDir;
      if (trust || folder === null) await issue(engine, { type: "trust", projectDir });
      setConfirm(undefined);
      const command: Create = draft.retry ?? {
        type: "create",
        taskId: crypto.randomUUID(),
        commandId: crypto.randomUUID(),
        projectDir,
        agentId,
        permission,
        text: draft.text.trim(),
        ...(modelId && { modelId }),
        ...(defaults.place === "copy" && { copy: {} }),
        ...(defaults.sources.modelId === "global" &&
          newTask.agentId === agentId &&
          Object.keys(newTask.options).length && { settings: newTask.options }),
        ...(draft.files.length && {
          attachments: draft.files.map((path) => ({ type: "file" as const, path })),
        }),
      };
      // Reuse the exact command after a transport failure. A lost receipt must not
      // turn an unchanged retry into a second job.
      change({ retry: command, folder, permission, agent: { id: agentId, modelId } });
      const r = await engine.request(command);
      if (r.type !== "receipt" || r.commandId !== command.commandId)
        throw new Error("missing_receipt");
      if (r.status !== "accepted" && r.status !== "done") {
        change({ retry: undefined });
        throw new Error("create_failed");
      }
      change({ text: "", files: [], selection: [0, 0], permission: undefined });
      onStarted(command.taskId);
      input.current?.focus();
    });
  }

  const pop = (key: PickMenu, button: HTMLElement) => setMenu({ key, anchor: anchorOf(button) });
  const option = (label: string, onClick: () => void, checked = false, hint?: string) => (
    <button key={label} type="button" className="mi board-option" onClick={onClick}>
      <span>
        {label}
        {hint && <small className="k2">{hint}</small>}
      </span>
      {checked && (
        <span className="v">
          <Icon name="check" />
        </span>
      )}
    </button>
  );
  return (
    <div className="dsp" aria-busy={busy}>
      <IconButton label={t.attach} icon="plus" disabled={busy} onClick={attach} />
      <button
        type="button"
        className="pl g"
        disabled={busy}
        aria-expanded={menu?.key === "folder"}
        title={folder ?? undefined}
        onClick={(e) => pop("folder", e.currentTarget)}
      >
        <Icon name="folder" size="s" />
        <b className="el">{folder === null ? t.scratch : folder ? baseName(folder) : t.pick}</b>
        <Icon name="cd" size="xs" />
      </button>
      <button
        type="button"
        className="pl g"
        disabled={busy}
        aria-expanded={menu?.key === "agent"}
        onClick={(e) => pop("agent", e.currentTarget)}
      >
        {agentId && <AgentIcon id={agentId} />}
        <b className="el">
          {agentId ? agentName(agentId) : t.chooseAgent}
          {model && ` · ${model.name}`}
        </b>
        <Icon name="cd" size="xs" />
      </button>
      {draft.files.length > 0 && (
        <div className="board-attachments">
          {draft.files.map((path) => (
            <span className="att" key={path} title={path}>
              <Icon name="file" size="s" />
              <PathLabel path={path} cwd={folder ?? undefined} />
              <IconButton
                icon="x"
                label={`${t.removeFile} ${baseName(path)}`}
                disabled={busy}
                onClick={() => change({ files: draft.files.filter((p) => p !== path) })}
              />
            </span>
          ))}
        </div>
      )}
      <input
        ref={input}
        aria-label={t.draft}
        placeholder={t.draft}
        value={draft.text}
        readOnly={busy}
        onChange={(e) => change({ text: e.target.value })}
        onSelect={(e) => {
          const el = e.currentTarget;
          draft.selection = [el.selectionStart ?? 0, el.selectionEnd ?? 0];
        }}
        onKeyDown={(e) => {
          if (!keys.match(e.nativeEvent, "send")) return;
          e.preventDefault();
          e.stopPropagation();
          dispatch();
        }}
      />
      <button
        type="button"
        className="pl"
        disabled={busy}
        aria-expanded={menu?.key === "permissions"}
        onClick={(e) => pop("permissions", e.currentTarget)}
      >
        <Icon name="shield" size="s" />
        {permissionLabels[permission][0]}
      </button>
      <button
        type="button"
        className="send"
        aria-label={t.dispatch}
        title={t.dispatch}
        disabled={busy || saving || !draft.text.trim()}
        onClick={() => dispatch()}
      >
        {busy ? <Spinner /> : <Icon name="up" />}
      </button>
      {menu && (
        <Popover
          label={shared[menu.key]}
          anchor={menu.anchor}
          width={316}
          onClose={() => setMenu(undefined)}
        >
          {menu.key === "folder" ? (
            <>
              {folders.map((p) => (
                <button
                  type="button"
                  key={p.projectDir}
                  className="mi board-option"
                  onClick={() => change({ folder: p.projectDir })}
                >
                  <Icon name="folder" />
                  <span>
                    {baseName(p.projectDir)}
                    <small className="k2">
                      <PathLabel path={p.projectDir} />
                    </small>
                  </span>
                  {folder === p.projectDir && (
                    <span className="v">
                      <Icon name="check" />
                    </span>
                  )}
                </button>
              ))}
              <div className="sep" />
              {option(t.pick, browse)}
              {option(t.scratch, () => change({ folder: null }), folder === null)}
            </>
          ) : menu.key === "permissions" ? (
            Object.entries(permissionLabels)
              .filter(([key]) => limitPermission(key as PermissionMode, permissionCeiling) === key)
              .map(([key, [label, hint]]) =>
                option(
                  label,
                  () => {
                    setMenu(undefined);
                    if (key === "all") setConfirm("all");
                    else if (key === "auto" && !canAuto) toast(shared.unavailable);
                    else change({ permission: key as PermissionMode });
                  },
                  key === permission,
                  hint,
                ),
              )
          ) : (
            <>
              {available.map((a) => (
                <div key={a.agentId}>
                  {option(
                    agentName(a.agentId),
                    () => change({ agent: { id: a.agentId } }),
                    a.agentId === agentId && !modelId,
                    shared.defaultModel,
                  )}
                  {a.models.map((m) =>
                    option(
                      m.name,
                      () => change({ agent: { id: a.agentId, modelId: m.id } }),
                      a.agentId === agentId && m.id === modelId,
                    ),
                  )}
                </div>
              ))}
              {option(t.chooseAgent, () => go({ page: "settings", section: "ai" }))}
            </>
          )}
        </Popover>
      )}
      {confirm && (
        <Confirm
          busy={busy}
          onClose={() => setConfirm(undefined)}
          info={
            confirm === "trust"
              ? {
                  title: shared.trust,
                  body: shared.trustBody,
                  detail: folder ?? undefined,
                  confirm: t.trustAndStart,
                }
              : {
                  title: t.permissionAll,
                  body: shared.allowAllBody,
                  confirm: t.useAll,
                  danger: true,
                }
          }
          onConfirm={() => {
            if (confirm === "trust") dispatch(true);
            else {
              change({ permission: "all" });
              setConfirm(undefined);
            }
          }}
        />
      )}
    </div>
  );
}
