import "./tools.css";
import type {
  ConnectCandidate,
  ConnectContext,
  ConnectServer,
  ConnectStatus,
  SkillDescriptor,
} from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { go, useRoute } from "../../../app/route.ts";
import { useApp } from "../../../app/store.ts";
import { Button, Icon, IconButton, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { openAsTool } from "../../tools/openAsTool.ts";
import { row, Select, toggle } from "../Controls.tsx";
import { baseName } from "../operations.ts";
import { Editor } from "./Editor.tsx";
import { type Key, keyOf, type Manage, scopeFor, useManage } from "./model.ts";
import { OutsideSettings } from "./Outside.tsx";
import { ServerDetails, ServerRow } from "./Server.tsx";
import { Switch } from "./Switch.tsx";
import { builtinNames, w } from "./text.ts";

export function ConnectSettings() {
  const route = useRoute();
  const [context, setContext] = useState<ConnectContext>(() => scopeFor(route));
  const projects = useApp((s) => s.projects),
    tasks = useApp((s) => s.tasks);
  const dirs = [...projects.values()]
    .filter((p) => p.trusted && !p.missing)
    .map((p) => p.projectDir);
  const dir = context.projectDir;
  const options = [
    { key: "global", label: w.global, value: {} as ConnectContext },
    ...dirs.map((projectDir) => ({
      key: projectDir,
      label: baseName(projectDir),
      hint: projectDir,
      value: { projectDir },
    })),
  ];
  const list = dir ? [...tasks.values()].filter((t) => t.projectDir === dir && !t.sideOf) : [];
  const task = tasks.get(context.taskId ?? "");
  return (
    <>
      <div className="oc-connect-scope">
        {dir && <span className="k3 t12">{w.next}</span>}
        <Select
          label={w.scope}
          value={dir ? baseName(dir) : w.global}
          options={options}
          onChange={setContext}
        />
        {!!dir && !!list.length && (
          <Select<ConnectContext>
            label={w.task}
            value={task?.title ?? w.project}
            options={[
              { key: "project", label: w.project, value: { projectDir: dir } },
              ...list.map((t) => ({
                key: t.taskId,
                label: t.title,
                value: { projectDir: dir, taskId: t.taskId },
              })),
            ]}
            onChange={setContext}
          />
        )}
      </div>
      <OutsideSettings />
      <Content key={JSON.stringify([context, task?.workDir, task?.agentId])} context={context} />
    </>
  );
}
type Layer =
  | { type: "edit"; server?: ConnectServer; candidate?: ConnectCandidate }
  | { type: "server"; key: Key }
  | { type: "skill"; skill: SkillDescriptor };
export function TaskSwitches({
  task,
  close,
}: {
  task: Required<ConnectContext>;
  close: () => void;
}) {
  const [context] = useState(() => ({ taskId: task.taskId, projectDir: task.projectDir }));
  return (
    <Sheet label={w.taskSettings} width={520} onClose={close} className="oc-connect-sheet">
      <div className="f">
        <b>{w.taskSettings}</b>
        <span className="sp" />
        <span className="k3 t12">{w.next}</span>
        <Button size="sm" onClick={close}>
          {w.done}
        </Button>
      </div>
      <Content context={context} taskOnly />
      <Button size="sm" onClick={() => go({ page: "settings", section: "mcp" })}>
        在主窗口管理工具
      </Button>
    </Sheet>
  );
}
function Content({ context, taskOnly }: { context: ConnectContext; taskOnly?: boolean }) {
  const { shell, connect: api } = useClient();
  const manage = useManage(api, context);
  const { busy, act } = manage;
  const [data, setData] = useState<{ status: ConnectStatus; skills: SkillDescriptor[] } | null>();
  const retry = useRef(() => {});
  const [candidates, setCandidates] = useState<ConnectCandidate[]>();
  const [layer, open] = useState<Layer>();
  const close = () => open(undefined);
  useEffect(() => {
    let generation = 0;
    function load() {
      const stamp = ++generation;
      void Promise.all([api.status(context), api.skills(context)]).then(
        ([status, skills]) => {
          if (generation === stamp) setData({ status, skills });
        },
        () => {
          if (generation === stamp) setData(null);
        },
      );
    }
    retry.current = load;
    const remove = api.subscribe(load);
    load();
    return () => {
      generation++;
      remove();
    };
  }, [api, context]);
  if (data === undefined)
    return (
      <span role="status">
        <Spinner />
        {w.loading}
      </span>
    );
  if (!data)
    return (
      <div className="gp">
        <div className="sr">
          {w.readFailed}
          <Button size="sm" onClick={() => retry.current()}>
            {w.retry}
          </Button>
        </div>
      </div>
    );
  const { status, skills } = data;
  const { servers, preferences: prefs, builtins } = status;
  if (taskOnly)
    return (
      <fieldset className="oc-connect" disabled={busy}>
        {servers.map((s) => (
          <div key={s.serverId} className="gp">
            <div className="sr">
              <bdi>{s.draft.name}</bdi>
              <span className="v">
                {!s.tools.length || s.changed ? (
                  <small>{s.changed ? w.changed : w.untested}</small>
                ) : (
                  <Switch
                    label={s.draft.name}
                    value={s}
                    target={{ kind: "server", ...keyOf(s) }}
                    manage={manage}
                  />
                )}
              </span>
            </div>
            {s.enabled &&
              s.tools.map((t) => (
                <div className="sr" key={t.name}>
                  <bdi>{t.name}</bdi>
                  <span className="v">
                    <Switch
                      label={t.name}
                      value={t}
                      target={{ kind: "server", ...keyOf(s), tool: t.name }}
                      manage={manage}
                    />
                  </span>
                </div>
              ))}
          </div>
        ))}
        {skills.length > 0 && (
          <>
            <h5>{w.skills}</h5>
            <div className="gp">
              {skills.map((s) => (
                <div className="sr" key={s.skillId}>
                  <span>
                    <bdi>{s.name}</bdi>
                    <small>{s.source}</small>
                  </span>
                  <span className="v">
                    {s.control === "disabled" ? (
                      w.disabled
                    ) : (
                      <Switch
                        label={s.name}
                        value={s}
                        target={{ kind: "skill", name: s.name }}
                        manage={manage}
                      />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        <h5>{w.builtins}</h5>
        <div className="gp">
          {builtins.map((b) => (
            <div className="sr" key={b.name}>
              <span>{builtinNames[b.name] ?? b.name}</span>
              <span className="v">
                <Switch
                  label={b.name}
                  value={b}
                  target={{ kind: "builtin", name: b.name }}
                  manage={manage}
                />
              </span>
            </div>
          ))}
        </div>
      </fieldset>
    );
  const server =
    layer?.type === "server"
      ? servers.find((s) => s.serverId === layer.key.serverId && s.version === layer.key.version)
      : undefined;
  function preference(patch: Partial<typeof prefs>) {
    void act(() => api.preferences({ ...prefs, ...patch }));
  }
  const duplicates = new Set<string>(),
    seen = new Set<string>();
  const normalize = (name: string) => name.normalize("NFKC").toLowerCase();
  for (const s of skills) {
    const key = normalize(s.name);
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return (
    <>
      <fieldset className="oc-connect" disabled={busy} aria-busy={busy}>
        {status.injectable === false && <p className="k2">{w.supported}</p>}
        <div className="gp">
          {servers.map((s) => (
            <ServerRow
              key={s.serverId}
              server={s}
              manage={manage}
              open={() => open({ type: "server", key: s })}
            />
          ))}
          <div className="sr">
            <Button size="sm" onClick={() => open({ type: "edit" })}>
              <Icon name="plus" size="xs" />
              {w.add}
            </Button>
            <span className="v">
              <Button
                size="sm"
                onClick={() => act(async () => setCandidates(await api.discover({})))}
              >
                <Icon name="search" size="xs" />
                {w.discover}
              </Button>
            </span>
          </div>
        </div>
        {candidates && (
          <>
            <h5>{w.found}</h5>
            <div className="gp">
              {!candidates.length && <div className="sr k2">{w.none}</div>}
              {candidates.map((c) => (
                <div className="sr" key={JSON.stringify([c.source, c.draft.name, c.draft.target])}>
                  <span>
                    {c.draft.name}
                    <small>
                      {w.from} {c.source}
                    </small>
                  </span>
                  <span className="v">
                    <Button size="sm" onClick={() => open({ type: "edit", candidate: c })}>
                      {w.import}
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        <h5>{w.skills}</h5>
        <div className="gp">
          {skills.map((s) => (
            <div className="sr" key={s.skillId}>
              <button
                type="button"
                className="oc-connect-name"
                onClick={() => open({ type: "skill", skill: s })}
              >
                <bdi>{s.name}</bdi>
                <small>
                  {s.source}
                  {s.preferred && duplicates.has(normalize(s.name)) && ` · ${w.preferred}`}
                </small>
              </button>
              <span className="v">
                {s.control === "disabled" ? (
                  <span className="k3 t12">{w.disabled}</span>
                ) : (
                  <Switch
                    label={s.name}
                    value={s}
                    target={{ kind: "skill", name: s.name }}
                    manage={manage}
                  />
                )}
              </span>
            </div>
          ))}
          <div className="sr">
            <Button
              size="sm"
              onClick={() =>
                act(async () => {
                  const { path } = await shell.pickFolder({});
                  if (path) await api.addFolder({ folder: path });
                })
              }
            >
              <Icon name="plus" size="xs" />
              {w.addSkill}
            </Button>
            <span className="v">
              {toggle(w.scan, prefs.scanHome, (scanHome) => preference({ scanHome })).content}
            </span>
          </div>
        </div>
        <details className="oc-connect-options">
          <summary>{w.extra}</summary>
          <h5>{w.skillOptions}</h5>
          <div className="gp">
            {toggle(w.menu, prefs.menu, (menu) => preference({ menu }), w.menuOnly).content}
            {
              row(
                w.priority,
                <Select
                  label={w.priority}
                  value={prefs.priority === "project" ? w.projectFirst : w.pluginFirst}
                  options={[
                    { label: w.projectFirst, value: "project" as const },
                    { label: w.pluginFirst, value: "plugin" as const },
                  ]}
                  onChange={(priority) => preference({ priority })}
                />,
              ).content
            }
          </div>
          <h5>{w.builtins}</h5>
          <div className="gp">
            {builtins.map((b) => (
              <div className="sr" key={b.name}>
                <span>
                  {builtinNames[b.name] ?? b.name}
                  <small>{b.name}</small>
                </span>
                <span className="v">
                  <Switch
                    label={b.name}
                    value={b}
                    target={{ kind: "builtin", name: b.name }}
                    manage={manage}
                  />
                </span>
              </div>
            ))}
          </div>
        </details>
      </fieldset>
      {layer?.type === "edit" && (
        <Editor
          manage={manage}
          server={layer.server}
          candidate={layer.candidate}
          close={close}
          saved={(key) => {
            if (layer.candidate) setCandidates(candidates?.filter((c) => c !== layer.candidate));
            open({ type: "server", key });
          }}
        />
      )}
      {server && (
        <ServerDetails
          key={server.version}
          server={server}
          manage={manage}
          close={close}
          edit={() => open({ type: "edit", server })}
        />
      )}
      {layer?.type === "skill" && (
        <SkillDetails skill={layer.skill} manage={manage} close={close} />
      )}
    </>
  );
}
function SkillDetails({
  skill,
  manage: { api, context, act, busy },
  close,
}: {
  skill: SkillDescriptor;
  manage: Manage;
  close: () => void;
}) {
  return (
    <Sheet
      label={skill.name}
      onClose={() => {
        if (!busy) close();
      }}
      className="oc-connect-sheet"
    >
      <IconButton icon="x" size="sm" label={w.done} onClick={close} />
      <h3>{skill.name}</h3>
      <p>{skill.source}</p>
      <p>{skill.control === "menu" ? w.menuOnly : w.disabled}</p>
      {skill.enabled && !skill.command && (
        <div className="bs">
          <Button
            disabled={busy}
            onClick={() =>
              act(async () => {
                const { text } = await api.expand({ context, skillId: skill.skillId });
                close();
                openAsTool({ title: skill.name, text });
              })
            }
          >
            {w.toolbox}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
