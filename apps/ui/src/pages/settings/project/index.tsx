import {
  effectiveSettings,
  limitPermission,
  type PermissionMode,
  projectKey,
  type SettingKey,
  type SettingSource,
} from "@olivercode/contracts";
import { type ReactNode, useState } from "react";
import { agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { taskBeforeSettings } from "../../../app/route.ts";
import { useSettings } from "../../../app/settings.tsx";
import { useApp, useStore } from "../../../app/store.ts";
import { Button, Icon, IconButton, Segmented } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { GitOptions } from "../../git/Preferences.tsx";
import { gitText } from "../../git/text.ts";
import { group, item, Select } from "../Controls.tsx";
import { shorter } from "../catalog.ts";
import { baseName, issue, pathKey } from "../operations.ts";
import type { Ask } from "../Preferences.tsx";
import { permissionLabels, shared } from "../text.ts";
import type { usePreferences } from "../useAction.ts";
import { type Change, inherit, settingsPatch } from "./model.ts";
import { policies, words as w } from "./text.ts";
import "./style.css";

type Preferences = ReturnType<typeof usePreferences>;
export function projectGroups(prefs: Preferences, ask: Ask) {
  return [
    group(
      "",
      item(
        w.title,
        <ProjectPage {...prefs} ask={ask} />,
        w.layer,
        w.defaultAgent,
        w.permission,
        w.copy,
        gitText.preferences,
        gitText.naming,
        gitText.writer,
        gitText.autoUpdate,
        gitText.prefix,
        gitText.mergeMethod,
        w.cleanup,
        w.scratch,
        w.response,
        w.resume,
        w.prepare,
        w.notice,
        w.reset,
      ),
    ),
  ];
}
const days = [0, 7, 30] as const;
const dayLabel = (n: number) => (n ? w.days(n) : w.keep);
const safe = (s: string) => s.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ");
function Command({ value, save }: { value: string; save: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  return (
    <>
      <input
        className="fld m"
        aria-label={w.prepare}
        placeholder={w.empty}
        maxLength={8192}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <Button size="sm" disabled={value === draft} onClick={() => save(draft)}>
        {w.save}
      </Button>
    </>
  );
}
function ProjectPage({ settings: s, save, ask }: Preferences & { ask: Ask }) {
  const projects = useApp((s) => s.projects);
  const tasks = useApp((s) => s.tasks);
  const agents = useApp((s) => s.agents);
  const { engine } = useClient();
  const { permissionCeiling } = useSettings();
  const store = useStore();
  const toast = useToast();
  const [chosen, choose] = useState(taskBeforeSettings);
  const [directory, setDirectory] = useState(
    () => tasks.get(chosen ?? "")?.projectDir ?? s.newTask.projectDir,
  );
  const [layer, setLayer] = useState<SettingSource>("project");
  const dirs = new Set([...projects.keys(), ...[...tasks.values()].map((t) => t.projectDir)]);
  const dir = directory && dirs.has(directory) ? directory : [...dirs][0];
  const project = dir ? projects.get(dir) : undefined;
  const list = dir
    ? [...tasks.values()].filter((t) => !t.sideOf && pathKey(t.projectDir) === pathKey(dir))
    : [];
  const task = list.find((t) => t.taskId === chosen) ?? list[0];
  const scope = {
    dir: layer === "global" ? undefined : dir,
    taskId: layer === "task" ? task?.taskId : undefined,
  };
  const current = effectiveSettings(s, scope.dir, scope.taskId);
  const { cleanup, sources } = current;
  const permission = limitPermission(current.permission, permissionCeiling);
  const restricted = permission !== current.permission;
  const allowed = scope.dir
    ? s.projectAllowedAgents?.[projectKey(s.projectAllowedAgents, scope.dir)]
    : undefined;
  const detail = [scope.dir, scope.taskId && task?.title]
    .filter(Boolean)
    .map((v) => safe(v ?? ""))
    .join("\n");
  const override = layer !== "global" && Object.values(sources).includes(layer);
  const set = (change?: Change) => {
    const patch = settingsPatch(s, scope, change);
    const next = effectiveSettings({ ...s, ...patch }, scope.dir, scope.taskId);
    const nextPermission = limitPermission(next.permission, permissionCeiling);
    const permissionChange = change ? "permission" in change : sources.permission === layer;
    const live =
      permissionChange && scope.taskId && task && task.permission !== nextPermission
        ? task
        : undefined;
    const apply = async () => {
      if (live && store.get().tasks.get(live.taskId)?.projectDir !== live.projectDir) {
        toast(w.failed);
        return false;
      }
      if (!(await save(patch))) return false;
      if (live) {
        try {
          if (store.get().tasks.get(live.taskId)?.projectDir !== live.projectDir)
            throw new Error("task_changed");
          await issue(engine, {
            type: "set_permission",
            taskId: live.taskId,
            permission: nextPermission,
          });
        } catch {
          await save({ taskSettings: s.taskSettings ?? {} });
          toast(w.failed);
          return false;
        }
      }
      return true;
    };
    const [label, hint] = permissionLabels[nextPermission];
    const warning =
      permissionChange && (live || nextPermission !== permission) && nextPermission !== "ask";
    const removes =
      shorter(cleanup.removeAfterDays, next.cleanup.removeAfterDays) ||
      (!cleanup.removeWithTask && next.cleanup.removeWithTask);
    if (warning || removes || !change) {
      ask(
        {
          title: !change ? w.resetTitle : warning ? w.update : w.cleanupTitle,
          body: [
            !change && w.resetBody,
            warning && w.check(label) + (nextPermission === "all" ? shared.allowAllBody : hint),
            removes && w.cleanupBody,
          ]
            .filter(Boolean)
            .join(" "),
          detail,
          confirm: w.apply,
          danger: true,
        },
        apply,
      );
    } else void apply();
  };
  function field(key: SettingKey, label: string, control: ReactNode, hint?: string) {
    const source = sources[key];
    const own = layer !== "global" && source === layer;
    return (
      <div className="sr">
        <span>
          {label}
          <small>
            <span className={own ? "bl" : ""}>{w.source(w[source])}</span>
            {hint && ` · ${hint}`}
          </small>
        </span>
        <span className="v">
          {control}
          {own && (
            <IconButton
              size="sm"
              icon="undo"
              label={`${label}，${w.reset}`}
              onClick={() => set(inherit(key))}
            />
          )}
        </span>
      </div>
    );
  }
  function pick<const T>(
    label: string,
    value: T,
    options: [T, string][],
    onChange: (v: T) => void,
  ) {
    return (
      <Select
        label={label}
        value={options.find(([v]) => v === value)?.[1] ?? String(value)}
        options={options.map(([value, label]) => ({ value, label }))}
        onChange={onChange}
      />
    );
  }
  const aiOptions: { label: string; value: Change }[] = [];
  if (layer === "global")
    aiOptions.push({ label: w.last, value: { agentId: undefined, modelId: null } });
  for (const { status: a } of agents.values()) {
    if (a.installed === false || (allowed && !allowed.includes(a.agentId))) continue;
    const agentId = a.agentId;
    const name = agentName(agentId);
    aiOptions.push({ label: `${name} · ${w.auto}`, value: { agentId, modelId: null } });
    for (const m of a.models)
      aiOptions.push({ label: `${name} · ${m.name}`, value: { agentId, modelId: m.id } });
  }
  const model = aiOptions.find(
    ({ value: v }) => v.agentId === current.agentId && (v.modelId ?? undefined) === current.modelId,
  );
  const labels = (Object.keys(permissionLabels) as PermissionMode[])
    .filter((v) => limitPermission(v, permissionCeiling) === v)
    .map((value) => ({
      value,
      label: permissionLabels[value][0],
      hint: permissionLabels[value][1],
    }));
  return (
    <div className="oc-project-settings">
      <div className="sr">
        <Segmented
          label={w.layer}
          value={layer}
          options={(["global", "project", "task"] as const).map((value) => ({
            value,
            label: w[value],
          }))}
          onChange={setLayer}
        />
        {override && (
          <Button size="sm" onClick={() => set()}>
            <Icon name="undo" size="s" />
            {w.all}
          </Button>
        )}
      </div>
      {layer !== "global" &&
        (dir ? (
          <div className="sr oc-project-summary">
            <span>
              <bdi>{safe(baseName(dir))}</bdi>
              <small>
                {w.count(list.length)} ·{" "}
                {project?.missing ? w.missing : project?.trusted ? w.trusted : w.untrusted}
              </small>
            </span>
            <span className="v">
              <Select
                label={w.projectLabel}
                value={safe(dir)}
                options={[...dirs].map((value) => ({ label: safe(value), value }))}
                onChange={setDirectory}
              />
            </span>
          </div>
        ) : (
          <p className="sr k2">{w.noProjects}</p>
        ))}
      {layer === "task" &&
        dir &&
        (task ? (
          <div className="sr">
            <span>{w.taskLabel}</span>
            <span className="v">
              <Select
                label={w.taskLabel}
                value={safe(task.title || shared.untitled)}
                options={list.map((t) => ({
                  key: t.taskId,
                  label: safe(t.title || shared.untitled),
                  value: t.taskId,
                }))}
                onChange={choose}
              />
            </span>
          </div>
        ) : (
          <p className="sr k2">{w.noTasks}</p>
        ))}
      {((layer === "task" && task) || (layer === "project" && dir) || layer === "global") && (
        <>
          <p className="oc-project-hint k2">
            {w.safety}
            {permissionCeiling &&
              permissionCeiling !== "all" &&
              w.ceiling(permissionLabels[permissionCeiling][0])}
            {scope.taskId && task && w.scopeTask + w.current(permissionLabels[task.permission][0])}
          </p>
          {field(
            "agentId",
            w.defaultAgent,
            <Select
              label={w.defaultAgent}
              value={
                model?.label ??
                current.modelId ??
                (current.agentId ? agentName(current.agentId) : w.last)
              }
              options={aiOptions}
              onChange={set}
            />,
            sources.agentId !== sources.modelId
              ? shared.defaultModel + w.source(w[sources.modelId])
              : undefined,
          )}
          {field(
            "permission",
            w.permission,
            <Select
              label={w.permission}
              value={permissionLabels[permission][0]}
              options={labels}
              onChange={(permission) => set({ permission })}
            />,
            restricted
              ? w.restricted(
                  permissionLabels[current.permission][0],
                  permissionLabels[permission][0],
                )
              : permissionLabels[permission][1],
          )}
          {field(
            "place",
            w.place,
            pick(
              w.place,
              current.place,
              [
                ["folder", w.folder],
                ["copy", w.copy],
              ],
              (place) => set({ place }),
            ),
          )}
          {layer !== "task" && (
            <GitOptions
              key={scope.dir ?? ""}
              dir={scope.dir}
              settings={s}
              save={(git) => set({ git })}
            />
          )}
          {field(
            "cleanup",
            w.cleanup,
            <>
              {pick(
                w.cleanup,
                cleanup.removeAfterDays,
                days.map((n) => [n, dayLabel(n)]),
                (removeAfterDays) => set({ cleanup: { ...cleanup, removeAfterDays } }),
              )}
              {pick(
                w.removeWith,
                cleanup.removeWithTask,
                [
                  [true, w.removeWith],
                  [false, w.keepWith],
                ],
                (removeWithTask) => set({ cleanup: { ...cleanup, removeWithTask } }),
              )}
            </>,
          )}
          {field(
            "responseMode",
            w.response,
            pick(
              w.response,
              current.responseMode,
              [
                ["stream", w.stream],
                ["turn", w.turn],
              ],
              (responseMode) => set({ responseMode }),
            ),
          )}
          {field(
            "browserAccess",
            "允许 AI 操作网页",
            pick(
              "允许 AI 操作网页",
              current.browserAccess,
              [
                ["off", "关"],
                ["ask", "新网站先问"],
                ["local", "本机网页不用问"],
              ],
              (browserAccess) => set({ browserAccess }),
            ),
          )}
          {field(
            "resumeAfterRestart",
            w.resume,
            pick(
              w.resume,
              current.resumeAfterRestart,
              [
                [true, w.yes],
                [false, w.no],
              ],
              (resumeAfterRestart) => set({ resumeAfterRestart }),
            ),
          )}
          {field(
            "prepareCommand",
            w.prepare,
            <Command
              key={JSON.stringify([scope, current.prepareCommand])}
              value={current.prepareCommand}
              save={(prepareCommand) => set({ prepareCommand })}
            />,
            w.hint,
          )}
          {field(
            "noticePolicy",
            w.notice,
            pick(w.notice, current.noticePolicy, policies, (noticePolicy) => set({ noticePolicy })),
          )}
          {layer === "global" && (
            <div className="sr">
              <span>
                {w.scratch}
                <small>{w.scratchBody}</small>
              </span>
              <span className="v">
                {pick(
                  w.scratch,
                  s.scratchCleanupDays,
                  days.map((n) => [n, dayLabel(n)]),
                  (scratchCleanupDays) => {
                    const apply = () => save({ scratchCleanupDays });
                    if (shorter(s.scratchCleanupDays, scratchCleanupDays))
                      ask(
                        {
                          title: w.cleanupTitle,
                          body: w.scratchBody,
                          confirm: w.apply,
                          danger: true,
                        },
                        apply,
                      );
                    else void apply();
                  },
                )}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
