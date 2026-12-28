import type { AppClient, ProjectAdvice, Tool } from "@olivercode/contracts";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { Dialog } from "../../app/Dialog.tsx";
import { folderName, folders } from "../../app/list.ts";
import { afterSend } from "../../app/organize/Behavior.tsx";
import { meters } from "../../app/quota.ts";
import { currentRoute, go, type Route, useRoute } from "../../app/route.ts";
import { toolIcon } from "../../app/Search.tsx";
import { QuotaList, resetTime } from "../../app/StatusBar.tsx";
import { useSettings } from "../../app/settings.tsx";
import { Avatar, agentIcon, agentName, relative, useOperation } from "../../app/shared.tsx";
import { useApp, useStore } from "../../app/store.ts";
import { text } from "../../app/text.ts";
import { Composer } from "../../composer/Composer.tsx";
import { CopyPicker } from "../../composer/CopyPicker.tsx";
import { DispatchButton } from "../../computers/Dispatch.tsx";
import { Button, Icon, Key, Meter, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { PreparationButton, ProjectActions } from "../git/Projects.tsx";
import { LaunchBudget } from "../settings/health/Memory.tsx";
import { checkProject, scratch } from "./NewProject.ts";

function useProjectAdvice(dir?: string) {
  const { engine } = useClient();
  const trusted = useApp((s) => !!dir && !!s.projects.get(dir)?.trusted);
  const [advice, set] = useState<{ dir: string; advice?: ProjectAdvice }>();
  useEffect(() => {
    if (!dir || !trusted) return;
    let active = true;
    void engine.request({ type: "project_advice", projectDir: dir }).then(
      (result) => {
        if (active && result.type === "project_advice") set({ dir, advice: result.advice });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [dir, trusted, engine]);
  return trusted && advice?.dir === dir ? advice?.advice : undefined;
}
function ProjectIcon({ dir }: { dir: string }) {
  const suggestion = useProjectAdvice(dir);
  return <Icon name={suggestion?.icon ?? "folder"} />;
}

function ToolStrip() {
  const { tools } = useClient();
  const [list, setList] = useState<Tool[] | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    let version = attempt;
    function refresh() {
      const current = ++version;
      void tools.list({}).then(
        (r) => {
          if (active && current === version) setList(r.tools.filter((t) => t.pinned));
        },
        () => {
          if (active && current === version) setList(null);
        },
      );
    }
    const unsubscribe = tools.subscribe(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [tools, attempt]);
  return (
    <div className="f oc-tools">
      {list === undefined ? (
        <Spinner />
      ) : list === null ? (
        <Button
          size="sm"
          kind="outline"
          onClick={() => {
            setList(undefined);
            retry((n) => n + 1);
          }}
        >
          <Icon name="reload" size="s" />
          {text.toolsFailed}
        </Button>
      ) : (
        list.map((t) => (
          <Button
            key={t.toolId}
            size="sm"
            kind="outline"
            title={t.manifest.description}
            onClick={() => go({ page: "tools", toolId: t.toolId })}
          >
            <span className={`oc-${t.manifest.category}`}>
              <Icon name={toolIcon(t)} size="s" />
            </span>
            <span className="el">{t.manifest.name}</span>
          </Button>
        ))
      )}
      <Button size="sm" onClick={() => go({ page: "tools" })}>
        {text.tools}
        <Icon name="cr" size="xs" />
      </Button>
    </div>
  );
}

function Quotas() {
  const agents = useApp((s) => s.agents);
  const { settings } = useSettings();
  const [anchor, setAnchor] = useState<Anchor>();
  const title = settings.quotaDisplay === "left" ? text.quota : text.usedQuota;
  return (
    <div>
      <div className="gh">{title}</div>
      <div className="gp">
        {[...agents].map(([id, { quota }]) => {
          const meter = meters(quota, settings.quotaDisplay)[0];
          return (
            <button
              key={id}
              type="button"
              className="sr"
              onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
            >
              <Avatar icon={agentIcon(id)} />
              <span className="sp el">
                <b>{agentName(id)}</b>
                {meter?.percent != null ? (
                  <Meter percent={meter.percent} low={meter.low} />
                ) : (
                  !meter && <small>{text.unknownQuota}</small>
                )}
              </span>
              {meter && (
                <span className="v n t12">
                  <b className="el">{meter.value}</b>
                  {meter.reset && resetTime(meter.reset, settings.clock)}
                </span>
              )}
            </button>
          );
        })}
        {!agents.size && <span className="sr k3">{text.unknownQuota}</span>}
      </div>
      {anchor && (
        <Popover
          label={title}
          width={330}
          anchor={anchor}
          align="end"
          onClose={() => setAnchor(undefined)}
        >
          <QuotaList />
        </Popover>
      )}
    </div>
  );
}

// Keep a new task's chosen directory with its draft across page switches.
// The cached value is a selection only. Recheck trust every time we come back.
const drafts = new WeakMap<AppClient, { path: string; temporary: boolean }>();

export default function NewPage() {
  const keys = useKeys();
  const client = useClient();
  const route = useRoute();
  const store = useStore();
  const groupId = route.page === "new" ? route.groupId : undefined;
  const group = useApp((s) => (groupId ? s.groups.get(groupId) : undefined));
  const { settings } = useSettings();
  const projects = useApp((s) => s.projects);
  const tasks = useApp((s) => s.tasks);
  const recent = useMemo(() => folders({ tasks, projects }).slice(0, 4), [tasks, projects]);
  const [selected, setSelected] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [temporary, setTemporary] = useState(false);
  const last = useRef<Route>(undefined);
  const { busy, run } = useOperation();
  const select = (path: string, temporary = false) => {
    drafts.set(client, { path, temporary });
    setSelected(path);
    setTemporary(temporary);
  };
  const choose = async (path: string, temporary = false) => {
    const result = await checkProject(client, store.get().projects, path);
    if (!result.trusted) {
      setPending(result.path);
      return;
    }
    select(result.path, temporary);
  };
  const prepare = () =>
    void run(async () => {
      const dir = await scratch(client);
      select(dir, true);
    }, text.scratchFailed);
  const incoming = useEffectEvent((next: Route) => {
    if (next.page !== "new" || next === last.current || busy) return;
    const first = !last.current;
    last.current = next;
    if (next.scratch || (!next.projectDir && settings.organizer?.startIn === "scratch"))
      return prepare();
    if (!next.projectDir && settings.organizer?.startIn === "choose") {
      setSelected(undefined);
      setTemporary(false);
      return;
    }
    const previous = drafts.get(client);
    const dir =
      next.projectDir ??
      (first
        ? (previous?.path ?? settings.newTask.projectDir ?? recent.find((f) => f.trusted)?.path)
        : undefined);
    if (dir)
      void run(() => choose(dir, previous?.path === dir && previous.temporary), text.pickFailed);
  });
  useEffect(() => {
    if (!busy) incoming(route);
  }, [route, busy]);
  const known = selected ? projects.get(selected) : undefined;
  const projectDir = known && (!known.trusted || known.missing) ? undefined : selected;
  const suggestion = useProjectAdvice(projectDir);
  return (
    <main className="mid pn">
      <div className="ctr oc-new">
        <div>
          <h1 className="hi">{group?.name ?? text.newHeading}</h1>
          <Composer
            groupId={groupId}
            projectDir={projectDir}
            initialText={route.page === "new" ? route.text : undefined}
            onProjectChange={(dir) =>
              dir ? void run(() => choose(dir), text.pickFailed) : prepare()
            }
            onStarted={(taskId) => {
              drafts.delete(client);
              if (currentRoute().page === "new" && !afterSend(taskId, settings, store.get()))
                go({ page: "task", taskId });
            }}
          />
          <LaunchBudget />
          <div className="f oc-project">
            <button
              type="button"
              className="pl oc-picker"
              disabled={busy}
              title={projectDir}
              onClick={() =>
                void run(async () => {
                  const { path } = await client.shell.pickFolder({});
                  if (path) await choose(path);
                }, text.pickFailed)
              }
            >
              <Icon name={suggestion?.icon ?? "folder"} size="s" />
              <span className="el">
                {projectDir && !temporary ? folderName(projectDir) : text.pick}
              </span>
            </button>
            <button
              type="button"
              className="pl oc-picker"
              aria-pressed={temporary}
              disabled={busy}
              onClick={prepare}
            >
              <Icon name="msg" size="s" />
              {text.noFolder}
            </button>
            {projectDir && (
              <CopyPicker
                groupId={groupId}
                key={projectDir}
                dir={projectDir}
                suggested={suggestion?.place}
              />
            )}
            <ProjectActions />
            <DispatchButton groupId={groupId} />
            {projectDir && !temporary && (
              <PreparationButton key={`prepare-${projectDir}`} workDir={projectDir} />
            )}
            {busy && <Spinner />}
            <span className="sp" />
            {keys.map.background && (
              <Key>
                {keys.keys("background").join(" ")} {text.background}
              </Key>
            )}
          </div>
          <ToolStrip />
          {!recent.length ? (
            <div className="gp oc-examples">
              {text.examples.map(([icon, name, detail]) => (
                <button
                  type="button"
                  key={name}
                  className="sr"
                  onClick={() => go({ page: "new", text: name, projectDir })}
                >
                  <Icon name={icon} />
                  <b>{name}</b>
                  <span className="k3">{detail}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="g2">
              <div>
                <div className="gh">{text.recent}</div>
                <div className="gp">
                  {recent.map(({ path, at }) => {
                    const active = path === projectDir;
                    return (
                      <button
                        key={path}
                        type="button"
                        className="sr"
                        title={path}
                        aria-pressed={active}
                        disabled={busy}
                        onClick={() => void run(() => choose(path), text.pickFailed)}
                      >
                        <span className={active ? "bl" : "k3"}>
                          <ProjectIcon dir={path} />
                        </span>
                        <span className="el">
                          <b>{folderName(path)}</b>
                          <small className="m el">{path}</small>
                        </span>
                        <span className="v n t12">
                          {active ? (
                            <span className="bl">
                              <Icon name="check" />
                            </span>
                          ) : at ? (
                            relative(at, settings.clock)
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <Quotas />
            </div>
          )}
        </div>
      </div>
      {pending && (
        <Dialog
          icon="folder"
          title={text.trustTitle(folderName(pending))}
          body={text.trustBody}
          busy={busy}
          onClose={() => setPending(undefined)}
          cancel={text.refuse}
          confirm={text.trust}
          onConfirm={() =>
            void run(async () => {
              await command(client.engine, { type: "trust", projectDir: pending });
              select(pending);
              setPending(undefined);
            }, text.trustFailed)
          }
        >
          <div className="path m">{pending}</div>
        </Dialog>
      )}
    </main>
  );
}
