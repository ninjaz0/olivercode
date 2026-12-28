import {
  ActionIcon,
  type ActionPlan,
  canSaveAction,
  type ProjectAction,
  type Task,
} from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { useSettings } from "../../app/settings.tsx";
import { useOperation } from "../../app/shared.tsx";
import { useApp } from "../../app/store.ts";
import { Button, Empty, Icon, IconButton, Segmented, Spinner, Toggle } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { applyAction } from "../../pages/settings/actions.ts";
import { webAddress } from "../WebPanel/address.ts";
import { t } from "./text.ts";

export function useActions(task: Task) {
  const { settings } = useSettings();
  const project = useApp((s) => s.projects.get(task.projectDir)?.actions);
  const defaults = settings.terminalActions ?? [];
  return { project: project ?? [], defaults, choices: project?.length ? project : defaults };
}

function Command({ value }: { value: string }) {
  return (
    <pre className="path m term-raw" dir="ltr">
      {value}
    </pre>
  );
}

export function ApproveAction({
  plan,
  close,
  run,
  busy,
}: {
  plan: ActionPlan;
  close: () => void;
  run: () => void;
  busy: boolean;
}) {
  const { action, scripts, workDir } = plan;
  return (
    <Sheet label={t.authorise} width={540} onClose={() => !busy && close()} className="term-sheet">
      <h3>{t.authorise}</h3>
      <p>{t.commandWarning}</p>
      <div className="term-label">{t.actionFolder}</div>
      <Command value={workDir} />
      <div className="term-label">
        {t.actionCommand}
        {action.source && <> · {action.source.file}</>}
      </div>
      <Command value={action.command} />
      {scripts?.map((s) => (
        <div key={s.name}>
          <div className="term-label">{s.name}</div>
          <Command value={s.command} />
        </div>
      ))}
      {action.previewUrl && <Command value={action.previewUrl} />}
      {action.stopOnSettle && <p>{t.stopOnSettle}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {t.cancel}
        </Button>
        <Button kind="primary" disabled={busy} onClick={run}>
          {busy && <Spinner />}
          {t.approve}
        </Button>
      </div>
    </Sheet>
  );
}

type View =
  | { type: "list" | "new" | "imports" }
  | { type: "edit" | "remove" | "candidate"; action: ProjectAction };
type Edit = {
  action: ProjectAction;
  label: string;
  save: (action: ProjectAction) => void;
  busy: boolean;
  cancel: () => void;
};

function EditAction({ action, label, save, busy, cancel }: Edit) {
  const [data, setData] = useState(action);
  const [error, setError] = useState(false);
  const patch = (values: Partial<ProjectAction>) => setData((old) => ({ ...old, ...values }));
  function submit() {
    const raw = data.previewUrl?.trim();
    const url = raw ? webAddress(raw, true) : undefined;
    if (
      !canSaveAction(data) ||
      !data.command.trim() ||
      !data.name.trim() ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(data.name + data.command) ||
      (raw && (!url || new URL(url).port === "0" || /[\\\s]/.test(raw)))
    )
      return setError(true);
    save({ ...data, name: data.name.trim(), previewUrl: url });
  }
  return (
    <>
      {data.source && (
        <p>
          {t.candidateHint} <bdi>{data.source.file}</bdi>
        </p>
      )}
      <label className="fg">
        <span>{t.actionName}</span>
        <input
          className="fld"
          maxLength={120}
          value={data.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      <label className="fg">
        <span>{t.actionCommand}</span>
        <textarea
          readOnly={!!data.source}
          className="fld m"
          rows={2}
          dir="ltr"
          maxLength={8192}
          value={data.command}
          onChange={(e) => patch({ command: e.target.value })}
        />
      </label>
      <fieldset className="term-icons" aria-label={t.actionIcon}>
        {ActionIcon.options.map((icon) => (
          <IconButton
            icon={icon}
            key={icon}
            label={t.icons[icon]}
            aria-pressed={(data.icon ?? "term") === icon}
            onClick={() => patch({ icon })}
          />
        ))}
      </fieldset>
      <label className="fg">
        <span>{t.previewUrl}</span>
        <input
          dir="ltr"
          className="fld m"
          maxLength={2048}
          placeholder={t.previewHint}
          value={data.previewUrl ?? ""}
          onChange={(e) => patch({ previewUrl: e.target.value })}
        />
      </label>
      <div className="term-switch">
        <span>{t.autoPreview}</span>
        <Toggle
          label={t.autoPreview}
          checked={data.openPreview}
          onChange={(openPreview) => patch({ openPreview })}
        />
      </div>
      <div className="term-switch">
        <span>{t.stopOnSettle}</span>
        <Toggle
          label={t.stopOnSettle}
          checked={!!data.stopOnSettle}
          onChange={(stopOnSettle) => patch({ stopOnSettle })}
        />
      </div>
      {error && (
        <p role="alert" className="rd">
          {t.invalidAction}
        </p>
      )}
      <div className="bs">
        <Button disabled={busy} onClick={cancel}>
          {t.cancel}
        </Button>
        <Button kind="primary" onClick={submit} disabled={busy}>
          {busy && <Spinner />}
          {label}
        </Button>
      </div>
    </>
  );
}

function Imports({ task, pick }: { task: Task; pick: (a: ProjectAction) => void }) {
  const { terminal } = useClient();
  const [result, setResult] = useState<Awaited<ReturnType<typeof terminal.candidates>>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    void terminal.candidates({ taskId: task.taskId, projectDir: task.workDir }).then(
      (value) => {
        if (!disposed) setResult(value);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
    };
  }, [terminal, task.taskId, task.workDir]);
  if (failed) return <p className="rd">{t.noProject}</p>;
  if (!result)
    return (
      <Empty>
        <Spinner />
        {t.loadingSources}
      </Empty>
    );
  return (
    <>
      <p>{t.candidateHint}</p>
      {result.invalid && <p className="rd">{t.invalidSource}</p>}
      {!result.actions.length && <Empty>{t.noCandidates}</Empty>}
      {result.actions.map((action) => (
        <button
          type="button"
          key={action.actionId}
          className="term-candidate"
          onClick={() => pick(action)}
        >
          <Icon name={action.icon ?? "term"} />
          <span>
            <bdi>{action.name}</bdi>
            <small>{action.source?.file}</small>
            <code className="m">{action.command}</code>
          </span>
          <Icon name="cr" size="s" />
        </button>
      ))}
    </>
  );
}

export function ManageActions({
  task,
  close,
  initial,
}: {
  task: Task;
  close: () => void;
  initial: "list" | "imports" | "new";
}) {
  const { engine } = useClient();
  const { update } = useSettings();
  const { project, defaults } = useActions(task);
  const [view, setView] = useState<View>({ type: initial });
  const [scope, setScope] = useState<"project" | "defaults">("project");
  const { run, busy } = useOperation();
  const toast = useToast();
  const actions = scope === "defaults" ? defaults : project;
  const cancel = () => setView({ type: "list" });
  function save(next?: ProjectAction) {
    const previous = view.type === "edit" || view.type === "remove" ? view.action : undefined;
    void run(async () => {
      let latest = actions;
      if (scope === "project") {
        const project = await engine.request({ type: "project", projectDir: task.projectDir });
        if (project.type !== "project" || !project.trusted) throw new Error();
        latest = project.actions;
      }
      const merged = applyAction(
        latest,
        previous,
        next ? { ...next, actionId: previous?.actionId ?? crypto.randomUUID() } : undefined,
      );
      if (!merged) return toast(t.saveFailed);
      if (scope === "defaults") await update({ terminalActions: merged });
      else
        await command(engine, {
          type: "save_project",
          projectDir: task.projectDir,
          actions: merged,
        });
      cancel();
    }, t.saveFailed);
  }
  const title = {
    list: t.manage,
    new: t.addAction,
    imports: t.imports,
    edit: t.edit,
    remove: t.deleteConfirm,
    candidate: t.pickAction,
  }[view.type];
  const leave = () => {
    if (!busy) {
      if (view.type === "list") close();
      else cancel();
    }
  };
  return (
    <Sheet label={title} width={520} onClose={leave} className="term-sheet">
      <h3>{title}</h3>
      {view.type === "list" && (
        <Segmented
          label={t.actions}
          value={scope}
          options={[
            { value: "project", label: t.local },
            { value: "defaults", label: t.defaults },
          ]}
          onChange={setScope}
          size="sm"
        />
      )}
      {scope === "project" && (
        <Command value={view.type === "list" ? task.projectDir : task.workDir} />
      )}
      {view.type === "imports" ? (
        <>
          <Imports task={task} pick={(action) => setView({ type: "candidate", action })} />
          <div className="bs">
            <Button onClick={cancel}>{t.cancel}</Button>
          </div>
        </>
      ) : view.type === "remove" ? (
        <>
          <Command value={view.action.command} />
          <div className="bs">
            <Button onClick={cancel} disabled={busy}>
              {t.cancel}
            </Button>
            <Button kind="danger" onClick={() => save()} disabled={busy}>
              {busy && <Spinner />}
              {t.remove}
            </Button>
          </div>
        </>
      ) : view.type === "list" ? (
        <>
          <p>{scope === "project" && project.length ? t.override : t.inherit}</p>
          {!actions.length && <Empty>{t.noActions}</Empty>}
          {actions.map((a) => (
            <div className="term-command" key={a.actionId}>
              <Icon name={a.icon ?? "term"} />
              <span>
                <bdi className="el">{a.name}</bdi>
                {a.source && <small>{a.source.file}</small>}
                <code className="m el">{a.command}</code>
              </span>
              <IconButton
                icon="pen"
                label={t.edit}
                size="sm"
                onClick={() => setView({ type: "edit", action: a })}
              />
              <IconButton
                icon="trash"
                label={t.remove}
                size="sm"
                onClick={() => setView({ type: "remove", action: a })}
              />
            </div>
          ))}
          <div className="bs">
            {scope === "project" && (
              <Button onClick={() => setView({ type: "imports" })}>{t.imports}</Button>
            )}
            <Button onClick={() => setView({ type: "new" })}>{t.addAction}</Button>
            <Button kind="primary" onClick={close}>
              {t.done}
            </Button>
          </div>
        </>
      ) : (
        <EditAction
          action={
            "action" in view
              ? view.action
              : { name: "", command: "", actionId: "", openPreview: false }
          }
          label={view.type === "candidate" ? t.pickAction : t.save}
          save={save}
          cancel={cancel}
          busy={busy}
        />
      )}
    </Sheet>
  );
}
