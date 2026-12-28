import type { AppClient, RepositorySet, Task } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { isBusy } from "../../app/status.ts";
import { useApp } from "../../app/store.ts";
import { baseName, issue } from "../../composer/model.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { clean, Pending, useRead, Window } from "./shared.tsx";
import { repoText as t } from "./text.ts";

export function memberDir(task: Task, path: string) {
  const sep = task.workDir.includes("\\") ? "\\" : "/";
  return path ? task.workDir + sep + path.replaceAll("/", sep) : task.workDir;
}
async function scan(client: AppClient, projectDir: string, details: boolean) {
  const r = await client.engine.request({ type: "project_repos", projectDir, details });
  if (r.type !== "project_repos") throw new Error("invalid_response");
  return r;
}
export function useRepositories(projectDir: string, task?: Task) {
  const client = useClient();
  const ready = task?.workspace.kind === "copy" ? task.workspace : undefined;
  const selection = useApp((s) => s.projects.get(projectDir)?.repositories);
  const inTask = !!task;
  const state = useRead(
    useCallback(async () => {
      if (ready)
        return [
          ...(ready.method === "worktree"
            ? [{ root: projectDir, path: "", current: ready.base, branches: [] }]
            : []),
          ...(ready.repositories?.filter((r) => !r.unavailable) ?? []),
        ];
      const r = await scan(client, projectDir, false);
      const choices = selection ?? r.selection;
      const picked = r.repositories.filter(
        (m) => !m.path || !choices || choices.selected.some((s) => s.root === m.root),
      );
      if (!inTask)
        for (const { root } of choices?.selected ?? [])
          if (!picked.some((r) => r.root === root))
            picked.push({ root, path: baseName(root), branches: [], external: true });
      return picked;
    }, [client, projectDir, ready, selection, inTask]),
  );
  return state.data ?? [];
}
export function RepoLabel({ count, open }: { count: number; open: () => void }) {
  return (
    <button type="button" className="pl f oc-git-action" onClick={open}>
      <Icon name="branch" size="s" />
      {t.title}
      {count > 0 && ` · ${count}`}
    </button>
  );
}
export function RepositoryPicker({
  projectDir,
  task,
  close,
  onSave,
}: {
  projectDir: string;
  task?: Task;
  close: () => void;
  onSave?: () => void;
}) {
  const client = useClient();
  const result = useRead(
    useCallback(async () => {
      const r = await scan(client, projectDir, true);
      if (!task?.taskId)
        for (const { root } of r.selection?.selected ?? []) {
          if (!r.repositories.some((m) => m.root === root)) {
            const m = await scan(client, root, true).then(
              (d) => d.repositories.find((x) => !x.path),
              () => undefined,
            );
            r.repositories.push({
              root,
              path: baseName(root),
              branches: m?.branches ?? [],
              external: true,
              unavailable: !m || m.unavailable,
            });
          }
        }
      return r;
    }, [client, projectDir, task?.taskId]),
  );
  if (!result.data)
    return (
      <Window title={t.title} close={close}>
        <Pending {...result} />
      </Window>
    );
  return (
    <Picker projectDir={projectDir} task={task} close={close} onSave={onSave} data={result.data} />
  );
}
function Picker({
  projectDir,
  task,
  close,
  onSave,
  data,
}: {
  projectDir: string;
  task?: Task;
  close: () => void;
  onSave?: () => void;
  data: Awaited<ReturnType<typeof scan>>;
}) {
  const client = useClient();
  const toast = useToast();
  const existing = task?.workspace.kind === "copy" ? task.workspace.repositories : [];
  const [repos, setRepos] = useState(() =>
    data.repositories.filter((r) => r.path && !existing?.some((e) => e.root === r.root)),
  );
  const [selection, select] = useState<RepositorySet>(() =>
    task
      ? { selected: [], shared: true }
      : (data.selection ?? {
          shared: true,
          selected:
            repos.length > 8
              ? []
              : repos.filter((r) => !r.unavailable).map(({ root }) => ({ root })),
        }),
  );
  const [candidate, setCandidate] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [waiting, wait] = useState(false);
  const submitted = useRef(false);
  const act = async (fn: () => Promise<void>) => {
    if (submitted.current) return;
    submitted.current = true;
    setError(undefined);
    setBusy(true);
    try {
      await fn();
    } catch {
      setError(t.attachFailed);
    } finally {
      submitted.current = false;
      setBusy(false);
    }
  };
  function change(root: string, enabled: boolean, base?: string) {
    const selected = task ? [] : selection.selected.filter((m) => m.root !== root);
    if (enabled) selected.push({ root, base });
    select({ ...selection, selected });
  }
  async function add() {
    await issue(client.engine, { type: "trust", projectDir: candidate });
    const repo = (await scan(client, candidate, true)).repositories.find((m) => !m.path);
    if (!repo || repo.unavailable || candidate === projectDir) {
      setError(t.missing);
      setCandidate("");
      return;
    }
    if (!repos.some((r) => r.root === candidate))
      setRepos([...repos, { ...repo, path: baseName(candidate), external: true }]);
    change(candidate, true);
    setCandidate("");
  }
  function save(reset = false) {
    if (task && isBusy(task)) {
      wait(true);
      return;
    }
    void act(async () => {
      if (task) {
        const s = selection.selected[0];
        if (!s) return;
        await issue(client.engine, {
          type: "attach_repo",
          taskId: task.taskId,
          projectDir: s.root,
          base: s.base,
        });
        toast(t.added);
      } else
        await issue(client.engine, {
          type: "save_project",
          projectDir,
          repositories: reset ? null : selection,
        });
      onSave?.();
      close();
    });
  }
  useEffect(() => {
    if (waiting && task && !isBusy(task)) {
      wait(false);
      save();
    }
  });
  return (
    <Window
      title={task ? t.add : t.title}
      close={close}
      busy={busy}
      error={error}
      confirm={candidate ? t.trust : task ? (isBusy(task) ? t.next : t.add) : t.use}
      disabled={
        waiting ||
        (!candidate &&
          !selection.selected.length &&
          !!(task || !data.repositories.some((m) => !m.path)))
      }
      onConfirm={() => (candidate ? void act(add) : save())}
    >
      {candidate ? (
        <>
          <p className="m">{clean(candidate)}</p>
          <p>{t.confirm}</p>
          <Button onClick={() => setCandidate("")}>{t.choose}</Button>
        </>
      ) : (
        <>
          <div className="gp oc-git-files">
            {repos.map((r) => {
              const value = selection.selected.find((m) => m.root === r.root);
              return (
                <div className="sr f" key={r.root}>
                  <label className="f sp">
                    <input
                      type={task ? "radio" : "checkbox"}
                      name={task ? "repository" : undefined}
                      checked={!!value}
                      disabled={waiting || busy || r.unavailable}
                      onChange={(e) => change(r.root, e.target.checked)}
                    />
                    <span className="sp el" title={clean(r.root)}>
                      {clean(r.path)}
                      <small>{clean(r.root)}</small>
                    </span>
                  </label>
                  {r.unavailable ? (
                    t.empty
                  ) : value ? (
                    <select
                      className="fld sm oc-repo-base"
                      aria-label={r.path}
                      value={value.base ?? ""}
                      disabled={waiting || busy}
                      onChange={(e) => change(r.root, true, e.target.value || undefined)}
                    >
                      <option value="">
                        {t.current}
                        {r.current ? ` · ${clean(r.current)}` : ""}
                      </option>
                      {r.branches.map((b) => (
                        <option key={b} value={b}>
                          {clean(b)}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              );
            })}
          </div>
          {!!data.suggestions.length && (
            <details>
              <summary>{t.suggested}</summary>
              {data.suggestions.map((p) => (
                <p className="m" key={p}>
                  {clean(p)}
                </p>
              ))}
            </details>
          )}
          {waiting ? (
            <p>{t.wait}</p>
          ) : (
            <div className="f">
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const { path } = await client.shell.pickFolder({});
                    if (path) setCandidate(path);
                  })
                }
              >
                <Icon name="plus" size="s" />
                {t.choose}
              </Button>
              <span className="sp" />
              {!task && data.selection && <Button onClick={() => save(true)}>{t.reset}</Button>}
            </div>
          )}
          {!task && !data.repositories.some((m) => !m.path) && (
            <label className="f">
              <input
                type="checkbox"
                checked={selection.shared}
                onChange={(e) => select({ ...selection, shared: e.target.checked })}
              />
              {t.include}
            </label>
          )}
        </>
      )}
    </Window>
  );
}
