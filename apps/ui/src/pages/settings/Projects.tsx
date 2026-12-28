import type { Project, ProjectAction, Task } from "@olivercode/contracts";
import { useMemo, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { applyAction } from "./actions.ts";
import { group, item, toggle } from "./Controls.tsx";
import { baseName, issue, pathKey } from "./operations.ts";
import type { Ask } from "./Preferences.tsx";
import { shared, words as w } from "./text.ts";
import { useAction } from "./useAction.ts";

interface Edit {
  project: Project;
  action?: ProjectAction;
}

function ActionDialog({
  edit,
  busy,
  save,
  close,
}: {
  edit: Edit;
  busy: boolean;
  save: (next: ProjectAction) => void;
  close: () => void;
}) {
  const { project, action } = edit;
  const [name, setName] = useState(action?.name ?? "");
  const [command, setCommand] = useState(action?.command ?? "");
  const [preview, setPreview] = useState(action?.openPreview ?? false);
  const [error, setError] = useState(false);
  const title = action ? w.editAction : w.add;
  return (
    <Sheet
      label={title}
      width={490}
      className="settings-action"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{title}</h3>
      <div className="path m" dir="ltr">
        {project.projectDir}
      </div>
      <label className="fg">
        <span>{w.name}</span>
        <input
          className="fld"
          readOnly={busy}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="fg">
        <span>{w.command}</span>
        <textarea
          className="fld m"
          dir="ltr"
          readOnly={busy || !!action?.source}
          rows={3}
          value={command}
          onChange={(e) => setCommand(e.target.value)}
        />
      </label>
      {toggle(w.openPreview, preview, setPreview).content}
      {error && (
        <span role="alert" className="rd">
          {w.invalidAction}
        </span>
      )}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {shared.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={busy}
          onClick={() => {
            if (!name.trim() || !command.trim()) return setError(true);
            save({
              ...action,
              actionId: action?.actionId ?? crypto.randomUUID(),
              name: name.trim(),
              command,
              openPreview: preview,
            });
          }}
        >
          {busy && <Spinner />}
          {w.save}
        </Button>
      </div>
    </Sheet>
  );
}

export function useProjectGroups(
  ask: Ask,
  tasks: ReadonlyMap<string, Task>,
  query: string,
  onImport: () => void,
) {
  const { engine } = useClient();
  const store = useStore();
  const all = useApp((s) => s.projects);
  const unavailable = useApp((s) => s.syncError || (s.missingLists && !s.projects.size));
  const untrust = useAction(engine, w.untrustFailed);
  const { run, busy } = useAction(engine, w.projectFailed);
  const toast = useToast();
  const [opened, setOpened] = useState<string | null>();
  const [edit, setEdit] = useState<Edit>();
  const projects = useMemo(
    () =>
      [...all.values()].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0),
      ),
    [all],
  );
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of tasks.values()) {
      const key = pathKey(task.projectDir);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [tasks]);
  const saveAction = async ({ project, action }: Edit, next?: ProjectAction) => {
    const projectDir = project.projectDir;
    const latest = store.get().projects.get(projectDir);
    const actions = latest && applyAction(latest.actions, action, next);
    if (!actions) {
      toast(w.staleAction);
      return false;
    }
    return run(() => issue(engine, { type: "save_project", projectDir, actions }));
  };
  const trusted = projects
    .filter((p) => p.trusted)
    .map(({ projectDir }) =>
      item(
        projectDir,
        <div className="sr">
          <span>
            {baseName(projectDir)}
            <small className="m" dir="ltr">
              {projectDir}
            </small>
          </span>
          <span className="v">
            <Button
              size="sm"
              onClick={() =>
                ask(
                  {
                    title: w.untrustTitle,
                    body: w.untrustBody,
                    detail: projectDir,
                    confirm: w.untrust,
                    danger: true,
                  },
                  () =>
                    untrust.run(async () => {
                      await issue(engine, { type: "untrust", projectDir });
                      toast(w.untrusted);
                    }),
                )
              }
            >
              {w.untrust}
            </Button>
          </span>
        </div>,
        w.untrust,
      ),
    );
  const tools = item(
    w.import,
    <div className="f settings-project-actions">
      <Button size="sm" onClick={onImport}>
        {w.import}
      </Button>
    </div>,
  );
  const folders = projects.map((project) => {
    const { projectDir, pinned, actions } = project;
    const name = project.displayName ?? baseName(projectDir);
    const expanded =
      opened === projectDir ||
      (opened === undefined &&
        (query
          ? !!actions.some((a) =>
              `${a.name} ${a.command}`.toLowerCase().includes(query.toLowerCase()),
            )
          : project === projects[0]));
    const pin = () =>
      void run(() => issue(engine, { type: "save_project", projectDir, pinned: !pinned }));
    return item(
      projectDir,
      <>
        <button
          type="button"
          className="sr"
          aria-expanded={expanded}
          onClick={() => setOpened(expanded ? null : projectDir)}
        >
          <span className="pic">{Array.from(name)[0]}</span>
          <span>
            <b>{name}</b>
            <small className="m" dir="ltr">
              {projectDir}
            </small>
          </span>
          <span className="v n t12">
            {pinned && <Icon name="pin" size="s" />}
            {w.taskCount(counts.get(pathKey(projectDir)) ?? 0)}
            <Icon name={expanded ? "cd" : "cr"} size="s" />
          </span>
        </button>
        {expanded && (
          <div className="settings-project">
            <div className="gp">
              {toggle(w.pin, pinned, pin).content}
              {project.displayName && (
                <div className="sr">
                  <span>显示名字</span>
                  <span className="v">
                    <Button
                      size="sm"
                      onClick={() =>
                        void run(() =>
                          issue(engine, { type: "save_project", projectDir, displayName: null }),
                        )
                      }
                    >
                      恢复文件夹名
                    </Button>
                  </span>
                </div>
              )}
            </div>
            <div className="gh">{w.actions}</div>
            <div className="gp">
              {actions.map((action) => (
                <div key={action.actionId} className="sr">
                  <span>
                    {action.name}
                    <small className="m" dir="ltr">
                      {action.command}
                    </small>
                  </span>
                  <span className="v">
                    {action.openPreview && <small>{w.openPreview}</small>}
                    <IconButton
                      icon="pen"
                      size="sm"
                      label={w.edit}
                      onClick={() => setEdit({ project, action })}
                    />
                    <IconButton
                      icon="x"
                      size="sm"
                      label={w.remove}
                      onClick={() =>
                        ask(
                          {
                            title: w.removeAction,
                            body: action.name,
                            detail: action.command,
                            confirm: w.remove,
                            danger: true,
                          },
                          () => saveAction({ project, action }),
                        )
                      }
                    />
                  </span>
                </div>
              ))}
              <div className="sr">
                <span className="v">
                  <Button
                    size="sm"
                    onClick={() =>
                      actions.length >= 50 ? toast(w.limitActions) : setEdit({ project })
                    }
                  >
                    {w.add}
                  </Button>
                </span>
              </div>
            </div>
          </div>
        )}
      </>,
      name,
      "显示名字",
      w.pin,
      w.actions,
      w.add,
      ...actions.flatMap((a) => [a.name, a.command]),
    );
  });
  const problem = item(w.projectsError, <Empty>{w.projectsError}</Empty>);
  return {
    trusted: group(
      w.trusted,
      ...(unavailable
        ? [problem]
        : trusted.length
          ? trusted
          : [item(w.noTrusted, <Empty>{w.noTrusted}</Empty>)]),
    ),
    proj: [
      group("", tools),
      group(
        "",
        ...(unavailable
          ? [problem]
          : folders.length
            ? folders
            : [item(w.noFolders, <Empty>{w.noFolders}</Empty>)]),
      ),
    ],
    dialog: edit && (
      <ActionDialog
        busy={busy}
        edit={edit}
        save={(next) =>
          void saveAction(edit, next).then((ok) => {
            if (ok) setEdit(undefined);
          })
        }
        close={() => setEdit(undefined)}
      />
    ),
  };
}
