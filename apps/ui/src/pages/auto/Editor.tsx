import type {
  BlankValues,
  PermissionMode,
  Schedule,
  ScheduleDraft,
  Tool,
} from "@olivercode/contracts";
import { ConditionCommand, effectiveSettings, limitPermission } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { Dialog } from "../../app/Dialog.tsx";
import { folderName } from "../../app/list.ts";
import { type Route, registerLeaveGuard } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { text as appText } from "../../app/text.ts";
import { usable } from "../../composer/Choices.tsx";
import { Button, Icon, IconButton, Segmented, Spinner, Toggle } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { checkProject } from "../start/NewProject.ts";
import { pickers } from "../tools/actions.ts";
import { options } from "../tools/common.tsx";
import { previewPrompts } from "../tools/model.ts";
import { ToolForm } from "../tools/ToolForm.tsx";
import { permissions, t } from "../tools/text.ts";
import "../tools/tools.css";
import {
  cadenceOf,
  filled,
  label,
  prefillFor,
  type TimeFields,
  timeFields,
  titleOf,
} from "./model.ts";
import { TimePicker } from "./TimePicker.tsx";
import { errorLabel, modes, problems, text } from "./text.ts";

export type Editing = { job?: Schedule; route?: Route; toolId?: string };
export function Editor({
  editing,
  close,
  removed,
  now,
  clock,
}: {
  editing: Editing;
  close: () => void;
  removed: (undo: { undoId: string }) => void;
  now: number;
  clock: Intl.DateTimeFormat;
}) {
  const { job, route, toolId } = editing;
  const client = useClient();
  const toast = useToast();
  const { settings, permissionCeiling } = useSettings();
  const projects = useApp((s) => s.projects);
  const agents = useApp((s) => s.agents);
  const candidates = [...agents.values()].map((a) => a.status).filter(usable);
  const recent = [...projects.values()]
    .filter((p) => !p.missing)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  const from = route && prefillFor(route);
  const [projectDir, setProject] = useState(
    () =>
      job?.projectDir ??
      from?.projectDir ??
      settings.newTask.projectDir ??
      recent.find((p) => p.trusted)?.projectDir ??
      "",
  );
  const defaults = effectiveSettings(settings, projectDir);
  const [agentId, setAgent] = useState(
    () => job?.agentId ?? from?.agentId ?? defaults.agentId ?? candidates[0]?.agentId ?? "",
  );
  const [requested, setPermission] = useState<PermissionMode>(job?.permission ?? "ask");
  const permission = limitPermission(requested, permissionCeiling);
  const [prompt, setPrompt] = useState(job?.work.kind === "text" ? job.work.text : "");
  const [name, setName] = useState(titleOf(job) ?? "");
  const [when, setWhen] = useState(() => timeFields(job?.cadence, now));
  const [mode, setMode] = useState<Schedule["mode"]>(job?.mode ?? "new");
  const [target, setTarget] = useState(job?.targetTaskId ?? "");
  const [policy, setPolicy] = useState<Schedule["busyPolicy"]>(job?.busyPolicy ?? "skip");
  const [condition, setCondition] = useState(job?.condition);
  const tasks = useApp((s) => s.tasks);
  const targets = useMemo(
    () =>
      [...tasks.values()].filter(
        (t) =>
          t.projectDir === projectDir &&
          t.workDir === projectDir &&
          t.agentId === agentId &&
          !t.sideOf &&
          t.workspace.kind === "folder" &&
          t.box !== "archived" &&
          (!t.scheduleId || t.scheduleId === job?.scheduleId),
      ),
    [tasks, projectDir, agentId, job?.scheduleId],
  );
  const selected = targets.find((t) => t.taskId === target);
  const [quiet, setQuiet] = useState(job?.quiet ?? false);
  const [catchUp, setCatchUp] = useState(job?.catchUp ?? true);
  const [tool, setTool] = useState<Tool>();
  const [values, setValues] = useState<BlankValues>(
    job?.work.kind === "tool" ? job.work.values : (from?.values ?? {}),
  );
  const [toolError, setToolError] = useState("");
  const [reload, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [leave, setLeave] = useState<{ quit: boolean; proceed: () => void }>();
  const lock = useRef(false);
  const cadence = useMemo(() => cadenceOf(when, now), [when, now]);
  const agent = candidates.find((a) => a.agentId === agentId);

  useEffect(() => {
    if (!toolId) return;
    let live = true;
    if (reload) setToolError("");
    const off = client.tools.subscribe((e) => {
      if (e.type === "removed" && e.toolId === toolId) {
        setTool(undefined);
        setToolError(problems.tool_missing);
      } else if (e.type === "tool" && e.tool.toolId === toolId) {
        setTool(e.tool);
        setToolError("");
      }
    });
    void client.tools.list({}).then(
      ({ tools }) => {
        if (!live) return;
        const found = tools.find((item) => item.toolId === toolId);
        if (!found) setToolError(problems.tool_missing);
        else setTool(found);
      },
      () => {
        if (live) setToolError(text.toolFailure);
      },
    );
    return () => {
      live = false;
      off();
    };
  }, [client, toolId, reload]);
  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    return registerLeaveGuard((next, proceed) => {
      if (lock.current) return;
      setLeave({
        quit: next === "quit",
        proceed: () => {
          proceed();
          setLeave(undefined);
          if (next !== "quit") close();
        },
      });
    });
  }, [dirty, busy, close]);
  function cancel() {
    if (lock.current) return;
    if (dirty) setLeave({ quit: false, proceed: close });
    else close();
  }
  function change(update: () => void) {
    if (lock.current) return;
    setDirty(true);
    setError("");
    update();
  }
  async function action(fn: () => Promise<void>, fallback: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorLabel(e, fallback));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function chooseFolder(value: string) {
    if (value) change(() => setProject(value));
    else
      void action(async () => {
        const { path } = await pickers(client).pickFolder({});
        if (path) {
          setProject(path);
          setDirty(true);
        }
      }, appText.pickFailed);
  }
  function save(confirmed = false) {
    if (condition !== undefined && !ConditionCommand.safeParse(condition).success)
      return setError(text.conditionEmpty);
    if (mode !== "new" && target && !selected) return setError(text.targetGone);
    if (!projectDir) return setError(text.folder);
    if (!agent) return setError(text.noAgent);
    if (typeof cadence === "string") return setError(cadence);
    if (toolId && !tool) return setError(toolError || text.toolFailure);
    if (tool) {
      const p = previewPrompts(tool.manifest, values);
      if (p.error || p.missing.length || !p.text)
        return setError(p.error || (p.missing.length ? t.missing(p.missing) : t.noPrompt));
    } else if (!prompt.trim()) return setError(text.prompt);
    const schedule: ScheduleDraft = {
      title: name.trim() || tool?.manifest.name,
      work: tool
        ? { kind: "tool", toolId: tool.toolId, values: filled(tool, values) }
        : { kind: "text", text: prompt.trim() },
      projectDir,
      agentId,
      permission,
      cadence,
      mode,
      busyPolicy:
        mode === "new" ? "skip" : mode === "fresh" && policy === "next_step" ? "next_turn" : policy,
      targetTaskId: mode !== "new" && target ? target : undefined,
      condition,
      quiet,
      catchUp,
      modelId:
        mode !== "new" && selected
          ? selected.modelId
          : job?.agentId === agentId
            ? job.modelId
            : defaults.agentId === agentId
              ? defaults.modelId
              : undefined,
      settings: job?.agentId === agentId ? job.settings : {},
    };
    setTrust(false);
    void action(async () => {
      if (confirmed) {
        try {
          await command(client.engine, { type: "trust", projectDir });
        } catch {
          setError(appText.trustFailed);
          return;
        }
      } else {
        try {
          const project = await checkProject(client, projects, projectDir);
          if (!project.trusted || project.path !== projectDir) {
            setTrust(true);
            return;
          }
        } catch {
          setError(appText.pickFailed);
          return;
        }
      }
      await client.schedules.save({ scheduleId: job?.scheduleId, schedule });
      close();
      toast(text.saved);
    }, text.saveFailure);
  }
  return (
    <Sheet label={text.title} width={540} className="auto-editor" onClose={cancel}>
      <div className="f" data-oc-dirty={dirty ? "" : undefined}>
        <h3>{job ? text.edit : text.create}</h3>
        <span className="sp" />
        {job && (
          <IconButton
            size="sm"
            icon="trash"
            label={text.remove}
            disabled={busy}
            onClick={() =>
              void action(async () => {
                const undo = await client.schedules.remove({ scheduleId: job.scheduleId });
                close();
                removed(undo);
              }, appText.rejected)
            }
          />
        )}
      </div>
      <div inert={busy}>
        {(toolId || titleOf(job)) && (
          <input
            className="fld auto-name"
            value={name}
            aria-label={text.name}
            maxLength={80}
            placeholder={tool?.manifest.name ?? text.name}
            onChange={(e) => change(() => setName(e.target.value))}
          />
        )}
        {toolId ? (
          <div className="tools-scope tools-form auto-tool">
            {toolError ? (
              <div className="rd" role="alert">
                {toolError}{" "}
                <Button size="sm" onClick={() => retry((x) => x + 1)}>
                  {text.retry}
                </Button>
              </div>
            ) : tool ? (
              <>
                <b>{text.tool(label(tool.manifest.name))}</b>
                <ToolForm
                  toolId={toolId}
                  manifest={tool.manifest}
                  files={tool.files}
                  values={values}
                  change={(values) => change(() => setValues(values))}
                />
              </>
            ) : (
              <Spinner />
            )}
          </div>
        ) : (
          <textarea
            className="fld auto-prompt"
            rows={2}
            placeholder={text.prompt}
            aria-label={text.prompt}
            maxLength={20000}
            value={prompt}
            onChange={(e) => change(() => setPrompt(e.target.value))}
          />
        )}
        <div className="gp">
          <TimePicker
            now={now}
            clock={clock}
            value={when}
            change={(patch: Partial<TimeFields>) => change(() => setWhen({ ...when, ...patch }))}
            cadence={cadence}
          />
          <div className="sr auto-where">
            {text.where}
            <div className="v">
              <label className="btn sm">
                <span className="el">
                  {projectDir ? label(folderName(projectDir)) : text.folder}
                </span>
                <Icon name="cd" size="xs" />
                <select
                  aria-label={text.folder}
                  title={label(projectDir)}
                  value={projectDir || "none"}
                  onChange={(e) => chooseFolder(e.target.value)}
                >
                  {!projectDir && (
                    <option disabled value="none">
                      {text.folder}
                    </option>
                  )}
                  {projectDir && !recent.some((p) => p.projectDir === projectDir) && (
                    <option value={projectDir}>{label(projectDir)}</option>
                  )}
                  {recent.map((p) => (
                    <option value={p.projectDir} key={p.projectDir}>
                      {label(p.projectDir)}
                    </option>
                  ))}
                  <option value="">{text.other}</option>
                </select>
              </label>
              <label className="btn sm">
                <span className="el">{agentId ? label(agentName(agentId)) : text.agent}</span>
                <Icon name="cd" size="xs" />
                <select
                  aria-label={text.agent}
                  value={agentId}
                  onChange={(e) =>
                    change(() => {
                      setAgent(e.target.value);
                      setPermission("ask");
                    })
                  }
                >
                  {!agent && (
                    <option disabled value={agentId}>
                      {text.agent}
                    </option>
                  )}
                  {candidates.map((a) => (
                    <option value={a.agentId} key={a.agentId}>
                      {label(agentName(a.agentId))}
                    </option>
                  ))}
                </select>
              </label>
              <label className="btn sm">
                <span className="el">{permissions[permission]}</span>
                <Icon name="cd" size="xs" />
                <select
                  aria-label={text.permission}
                  value={permission}
                  onChange={(e) => change(() => setPermission(e.target.value as PermissionMode))}
                >
                  {options(permissions)
                    .filter((p) => limitPermission(p.value, permissionCeiling) === p.value)
                    .filter(
                      (p) =>
                        p.value !== "auto" ||
                        agent?.capabilities.autoReview ||
                        permission === "auto",
                    )
                    .map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                </select>
              </label>
            </div>
          </div>
          <div className="sr">
            {text.mode}
            <div className="v">
              <Segmented
                size="sm"
                label={text.mode}
                value={mode}
                options={options(modes)}
                onChange={(v) => change(() => setMode(v))}
              />
            </div>
          </div>
          {mode !== "new" && (
            <>
              <div className="sr auto-where">
                <span>
                  {text.binding}
                  <small>{mode === "fresh" ? text.freshHint : target ? text.fixedHint : ""}</small>
                </span>
                <div className="v">
                  <label className="btn sm">
                    <span className="el">
                      <bdi>
                        {target
                          ? selected
                            ? label(selected.title)
                            : text.targetGone
                          : text.firstTask}
                      </bdi>
                    </span>
                    <Icon name="cd" size="xs" />
                    <select
                      aria-label={text.binding}
                      value={target}
                      onChange={(e) => change(() => setTarget(e.target.value))}
                    >
                      <option value="">{text.firstTask}</option>
                      {target && !selected && (
                        <option value={target} disabled>
                          {text.targetGone}
                        </option>
                      )}
                      {targets.map((t) => (
                        <option key={t.taskId} value={t.taskId}>
                          {label(t.title)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              <div className="sr">
                {text.busy}
                <div className="v">
                  <Segmented
                    size="sm"
                    label={text.busy}
                    options={options(text.policies).filter(
                      (p) => mode !== "fresh" || p.value !== "next_step",
                    )}
                    value={mode === "fresh" && policy === "next_step" ? "next_turn" : policy}
                    onChange={(v) => change(() => setPolicy(v))}
                  />
                </div>
              </div>
            </>
          )}
          <div className="sr">
            {text.condition}
            <div className="v">
              <Toggle
                label={text.condition}
                checked={condition !== undefined}
                onChange={(v) => change(() => setCondition(v ? "" : undefined))}
              />
            </div>
          </div>
          {condition !== undefined && (
            <div className="sr auto-condition">
              <input
                className="fld m"
                value={condition}
                maxLength={2048}
                spellCheck={false}
                aria-label={text.conditionHint}
                placeholder={text.conditionHint}
                onChange={(e) => change(() => setCondition(e.target.value))}
              />
              <small>{text.askBefore}</small>
            </div>
          )}
          <div className="sr">
            {text.quiet}
            <div className="v">
              <Toggle
                checked={quiet}
                label={text.quiet}
                onChange={(v) => change(() => setQuiet(v))}
              />
            </div>
          </div>
          <div className="sr">
            {text.catchUp}
            <div className="v">
              <Toggle
                checked={catchUp}
                label={text.catchUp}
                onChange={(v) => change(() => setCatchUp(v))}
              />
            </div>
          </div>
        </div>
      </div>
      {(error || !agent) && (
        <div className="rd auto-error" role="alert">
          {error || text.noAgent}
        </div>
      )}
      <div className="bs">
        <Button size="lg" disabled={busy} onClick={close}>
          {text.cancel}
        </Button>
        <Button
          size="lg"
          kind="primary"
          disabled={busy || !agent || typeof cadence === "string" || (!!toolId && !tool)}
          onClick={() => save()}
        >
          {busy && <Spinner />}
          {text.save}
        </Button>
      </div>
      {trust && (
        <Dialog
          title={appText.trustTitle(label(folderName(projectDir)))}
          body={appText.trustBody}
          busy={busy}
          confirm={appText.trust}
          onConfirm={() => save(true)}
          onClose={() => setTrust(false)}
        >
          <div className="path">{label(projectDir)}</div>
        </Dialog>
      )}
      {leave && (
        <Dialog
          title={text.leave}
          quit={leave.quit}
          busy={false}
          danger
          cancel={text.stay}
          confirm={text.discard}
          onClose={() => setLeave(undefined)}
          onConfirm={leave.proceed}
        />
      )}
    </Sheet>
  );
}
