import { type AgentStatus, agentLocks, type Quota, type SetupAgent } from "@olivercode/contracts";
import { type ReactNode, useId, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { Button, Empty, Icon, IconButton, Meter, Segmented, Toggle } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { agentFields } from "../health/local/text.ts";
import { AddDialog } from "./AddAiDialog.tsx";
import {
  AccountButtons,
  Avatar,
  account,
  canInstall,
  ErrorLine,
  InstallButton,
  iconOf,
  Loading,
  Progress,
  summary,
} from "./controls.tsx";
import { Accounts, InstancePreferences, Models, ProjectAgents, UpdateRows } from "./Instances.tsx";
import { loggingIn } from "./login.ts";
import { NetworkProxy } from "./NetworkProxy.tsx";
import { ProgramForm } from "./ProgramForm.tsx";
import { copy, problem } from "./text.ts";
import { useSetup, type View } from "./useSetup.ts";
import { VendorOptions } from "./VendorOptions.tsx";

function Row({ label, hint, children }: { label: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="sr">
      <span>
        {label}
        {hint && <small className="m">{hint}</small>}
      </span>
      <span className="v">{children}</span>
    </div>
  );
}

function meters(quota?: Quota) {
  if (quota?.kind !== "known") return [];
  return quota.pools.flatMap((pool) =>
    pool.meters.map((m) => {
      const used =
        m.usedPercent ??
        (m.limit && m.limit > 0
          ? m.remaining != null
            ? (1 - m.remaining / m.limit) * 100
            : m.used != null
              ? (m.used / m.limit) * 100
              : undefined
          : undefined);
      const left = used != null ? Math.round(100 - Math.min(100, Math.max(0, used))) : undefined;
      const reset = m.resetsAt
        ? new Date(m.resetsAt).toLocaleString("zh-CN", {
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "";
      return {
        id: `${pool.poolId}/${m.meterId}`,
        label: m.label ?? m.window ?? pool.label,
        left,
        reset,
      };
    }),
  );
}
function QuotaRows({ quota, compact = false }: { quota?: Quota; compact?: boolean }) {
  const { settings } = useSettings();
  const items = meters(quota);
  if (!items.length) return <span className={compact ? "k3" : "sr k3"}>{copy.unknown}</span>;
  return (compact ? items.slice(0, 1) : items).map((m, i) => {
    const value =
      m.left === undefined ? undefined : settings.quotaDisplay === "left" ? m.left : 100 - m.left;
    return (
      <span className={compact ? "f n ai-gap" : "sr n ai-quota"} key={m.id}>
        {!compact && <span className="el">{m.label || copy.visibleQuota(i + 1)}</span>}
        {value === undefined ? (
          <span className="k3">{copy.unknown}</span>
        ) : (
          <>
            <Meter percent={value} width={compact ? 84 : undefined} low={(m.left ?? 100) < 30} />
            <span>{value}%</span>
          </>
        )}
        {!compact && m.reset && <span className="k3 t12">{copy.reset(m.reset)}</span>}
      </span>
    );
  });
}

function Defaults({ status, view }: { status: AgentStatus; view: View }) {
  const { settings, update } = useSettings();
  const id = status.agentId;
  const current = settings.newTask;
  const options = current.options;
  const configurable = status.configOptions.filter((o) => o.category !== "model");
  if (!configurable.length || (current.agentId && current.agentId !== id)) return null;
  const save = (key: string, value: string | boolean) => {
    void view.act(id, copy.saving, copy.failedSave, () =>
      update({ newTask: { ...current, agentId: id, options: { ...options, [key]: value } } }),
    );
  };
  return (
    <>
      <h5>{copy.newTask}</h5>
      <div className="gp">
        {configurable.map((o) => (
          <Row label={o.name} key={o.id}>
            {o.type === "boolean" ? (
              <Toggle
                label={o.name}
                checked={Boolean(options[o.id] ?? o.currentValue)}
                onChange={(v) => save(o.id, v)}
              />
            ) : (
              <Segmented
                size="sm"
                label={o.name}
                options={o.options.flatMap((item) => {
                  if (typeof item.value === "string")
                    return [{ value: item.value, label: item.name }];
                  if (!Array.isArray(item.options)) return [];
                  return item.options.flatMap((choice) =>
                    choice &&
                    typeof choice === "object" &&
                    "value" in choice &&
                    typeof choice.value === "string" &&
                    "name" in choice &&
                    typeof choice.name === "string"
                      ? [{ value: choice.value, label: choice.name }]
                      : [],
                  );
                })}
                value={String(options[o.id] ?? o.currentValue)}
                onChange={(v) => save(o.id, v)}
              />
            )}
          </Row>
        ))}
      </div>
    </>
  );
}

function Details({
  view,
  agent,
  onBack,
  select,
}: {
  view: View;
  agent: SetupAgent;
  onBack: () => void;
  select: (id: string) => void;
}) {
  const { setup, shell } = useClient();
  const { settings, policy } = useSettings();
  const formId = useId();
  const [pending, setPending] = useState("");
  const [edit, setEdit] = useState<boolean | "key">(false);
  const [remove, setRemove] = useState(false);
  const [removeFile, setRemoveFile] = useState(false);
  const id = agent.agentId;
  const locked = agentLocks(policy, id);
  const engine = view.engineAgents.get(id);
  const status = engine?.status;
  const busy = view.busy.has(id) || view.installs.has(id);
  const usable = agent.enabled && agent.state === "ready";
  const choose = async () => {
    const { paths } = await shell.pickFiles({ multiple: false });
    if (paths[0]) await view.configure({ agentId: id, path: paths[0] });
  };
  const chooseProgram = () => void view.act(id, copy.checking, copy.failedPick, choose);
  const confirmRemove = async () => {
    const success = await view.act(id, copy.deleting, copy.failedRemove, async () => {
      await setup.removeCustom({
        agentId: id,
        removeVersion: removeFile ? agent.version : undefined,
      });
      await view.load(false);
    });
    if (success) onBack();
  };
  return (
    <>
      <div className="f ai-detail">
        <IconButton label={copy.back} icon="cl" onClick={onBack} />
        <Avatar icon={iconOf(agent.driverId ?? id)} large />
        <div>
          <h2>{agent.name}</h2>
          <span className="k3 n">{summary(agent, status)}</span>
        </div>
        <span className="sp" />
        {locked.includes("enabled") ? (
          <Icon name="lock" />
        ) : (
          <Toggle
            checked={agent.enabled}
            label={copy.use(agent.name)}
            onChange={(enabled) => {
              if (!busy)
                void view.act(id, copy.saving, copy.failedSave, () =>
                  view.configure({ agentId: id, enabled }),
                );
            }}
          />
        )}
      </div>
      {!!locked.length && (
        <p className="k3">
          由组织设置 · {locked.map((key) => agentFields[key]).join("、")} ·{" "}
          {policy?.support ?? "请联系组织管理员"}
        </p>
      )}
      <ErrorLine message={view.errors.get(id)} />
      {agent.driverId === "pi" && (
        <p className="k3">
          Pi 目前只能对话，不能读取或修改项目，也不能运行命令。点登录后，在窗口里输入
          /login。启动参数只支持 --thinking 和思考级别。
        </p>
      )}
      {agent.storage && agent.storage !== "encrypted" && (
        <ErrorLine
          message={[copy.storage[agent.storage], agent.missingEnv?.join("、")]
            .filter(Boolean)
            .join(" · ")}
        />
      )}
      <ErrorLine
        message={agent.argumentIssue ? problem(agent.argumentIssue, copy.invalidArgs) : undefined}
      />
      {usable && (
        <>
          <div className="gp">
            <Row label={loggingIn(view.states.get(id)) ? copy.account : account(status)}>
              <AccountButtons chooseProgram={chooseProgram} view={view} agent={agent} />
            </Row>
            <Accounts view={view} agent={agent} select={select} edit={() => setEdit("key")} />
          </div>
          <h5 className="f ai-gap">
            {settings.quotaDisplay === "left" ? copy.quota : copy.usedQuota}
            {status?.capabilities.quota && (
              <IconButton
                icon="reload"
                size="sm"
                label={copy.refresh}
                disabled={busy}
                onClick={() => void view.perform(id, "refresh_quota")}
              />
            )}
          </h5>
          <div className="gp">
            <QuotaRows quota={engine?.quota} />
          </div>
          {status && <Defaults status={status} view={view} />}
          <Models view={view} agent={agent} />
        </>
      )}
      <h5>{copy.program}</h5>
      <div className="gp">
        <Row label={copy.version} hint={summary(agent, status)}>
          {view.installs.has(id) ? (
            <Progress view={view} id={id} />
          ) : (
            <>
              <Button
                size="sm"
                disabled={busy || !agent.enabled || view.loading}
                onClick={() => (agent.version ? void view.checkUpdates(id) : void view.load(true))}
              >
                {view.loading || busy
                  ? copy.checking
                  : agent.version
                    ? copy.checkVersions
                    : copy.check}
              </Button>
              {((agent.source === "builtin" && !agent.pathChosen) ||
                agent.registryVersions?.length) &&
                agent.enabled && <InstallButton view={view} items={[agent]} />}
            </>
          )}
        </Row>
        {agent.update && (
          <div className="sr ai-version">
            <span>
              {copy.updateState[agent.update.state]} ·{" "}
              {new Date(agent.update.checkedAt).toLocaleString("zh-CN")}
              <small>{agent.update.source}</small>
              {agent.update.state === "available" && (
                <>
                  {agent.update.command && <small className="m">{agent.update.command}</small>}
                  {!agent.update.canUpdate && (
                    <small>
                      {agent.update.owner === "unknown" ? copy.manualUpdate : copy.inUse}
                    </small>
                  )}
                </>
              )}
            </span>
          </div>
        )}
        <Row label={copy.location} hint={agent.path ?? copy.unknown}>
          {agent.source === "builtin" && agent.pathChosen && !locked.includes("path") && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void view.act(id, copy.checking, copy.failedSave, () =>
                  view.configure({ agentId: id, path: null }),
                )
              }
            >
              {copy.auto}
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy || locked.includes("path") || id.startsWith("custom-registry-")}
            onClick={chooseProgram}
          >
            {copy.select}
          </Button>
        </Row>
        <InstancePreferences agent={agent} view={view} />
        <VendorOptions agent={agent} view={view} />
        <Row label={copy.profile} hint={agent.configDir ?? copy.noProfile} />
        <Row label={copy.args} hint={agent.argumentTarget === "adapter" ? copy.adapter : copy.cli}>
          <span className="k3 m el" title={agent.args.join(" ")}>
            {agent.args.join(" ") || copy.none}
          </span>
          <Button
            size="sm"
            disabled={busy || locked.includes("args")}
            onClick={() => setEdit(true)}
          >
            {copy.edit}
          </Button>
        </Row>
        <Row
          label={copy.environment}
          hint={agent.storage ? copy.storage[agent.storage] : undefined}
        >
          <span className="k3 m el" title={agent.envNames.join("、")}>
            {agent.envNames.join("、") || copy.none}
          </span>
          <Button size="sm" disabled={busy || locked.includes("env")} onClick={() => setEdit(true)}>
            {copy.edit}
          </Button>
        </Row>
        {!locked.length && (agent.removable ?? agent.source === "custom") && (
          <Row label={agent.name}>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setRemoveFile(false);
                setRemove(true);
              }}
            >
              {copy.remove}
            </Button>
          </Row>
        )}
      </div>
      {edit && (
        <Sheet
          label={copy.program}
          width={460}
          className="ai-sheet"
          onClose={() => {
            if (!pending) setEdit(false);
          }}
        >
          <h3>{copy.program}</h3>
          <ProgramForm
            keyLogin={edit === "key"}
            view={view}
            agent={agent}
            formId={formId}
            pending={pending}
            setPending={setPending}
            onSaved={() => setEdit(false)}
          />
          <div className="bs">
            <Button size="lg" disabled={!!pending} onClick={() => setEdit(false)}>
              {copy.cancel}
            </Button>
            <Button size="lg" kind="primary" type="submit" form={formId} disabled={!!pending}>
              {pending || copy.save}
            </Button>
          </div>
        </Sheet>
      )}
      {remove && (
        <Sheet label={copy.remove} className="ai-sheet" onClose={() => setRemove(false)}>
          <h3>{copy.removePrompt(agent.name)}</h3>
          {agent.registryVersions && agent.version && (
            <div className="sr">
              <span>同时删除程序 {agent.version}</span>
              <Toggle checked={removeFile} onChange={setRemoveFile} label="同时删除程序" />
            </div>
          )}
          <ErrorLine message={view.errors.get(id)} />
          <div className="bs">
            <Button size="lg" disabled={busy} onClick={() => setRemove(false)}>
              {copy.cancel}
            </Button>
            <Button size="lg" kind="danger" disabled={busy} onClick={() => void confirmRemove()}>
              {busy ? copy.deleting : copy.remove}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

export function AiSettings({
  initialAgentId,
  initialAdd = false,
}: {
  initialAgentId?: string;
  initialAdd?: boolean;
} = {}) {
  const view = useSetup();
  const { settings } = useSettings();
  const [selected, setSelected] = useState(initialAgentId);
  const [adding, setAdding] = useState(initialAdd);
  const table = useRef<HTMLTableElement>(null);
  const current = view.agents?.find((a) => a.agentId === selected);
  const items =
    view.agents?.filter(
      (a) =>
        !["buddy", "trae"].includes(a.agentId) ||
        a.state !== "missing" ||
        a.pathChosen ||
        view.installs.has(a.agentId),
    ) ?? [];
  const updates = items.filter(
    (a, i) =>
      a.update?.canUpdate && items.findIndex((b) => b.update?.canUpdate && b.path === a.path) === i,
  );
  const back = () => {
    setSelected(undefined);
    requestAnimationFrame(() =>
      table.current
        ?.querySelector<HTMLButtonElement>(`button[data-agent="${CSS.escape(selected ?? "")}"]`)
        ?.focus(),
    );
  };
  return (
    <div className="ai-setup">
      <ErrorLine message={view.loadError} retry={() => void view.load(true)} />
      {!view.agents && view.loading ? (
        <Loading>{copy.loading}</Loading>
      ) : current ? (
        <Details
          key={current.agentId}
          agent={current}
          view={view}
          onBack={back}
          select={setSelected}
        />
      ) : (
        <>
          <div className="f ai-heading">
            <h2>{copy.title}</h2>
            <span className="sp" />
            <IconButton
              icon="reload"
              size="sm"
              label={copy.check}
              disabled={view.loading}
              onClick={() => void view.load(true)}
            />
            <Button
              size="sm"
              disabled={view.loading || view.busy.has("updates")}
              onClick={() => void view.checkUpdates()}
            >
              {view.busy.get("updates") ?? copy.checkVersions}
            </Button>
            <InstallButton all view={view} items={updates} />
            <Button size="sm" onClick={() => setAdding(true)}>
              <Icon name="plus" size="s" />
              {copy.add}
            </Button>
          </div>
          {!items.some((a) => a.agentId === "test") && (
            <InstallButton
              batch
              view={view}
              items={items.filter(
                (a) =>
                  ["codex", "claude", "anti"].includes(a.agentId) &&
                  a.state === "missing" &&
                  canInstall(a),
              )}
            />
          )}
          {!items.length ? (
            <Empty>{copy.empty}</Empty>
          ) : (
            <div className="gp">
              <table className="tb" ref={table}>
                <thead>
                  <tr>
                    <th>{copy.name}</th>
                    <th>{copy.account}</th>
                    <th>{settings.quotaDisplay === "left" ? copy.quota : copy.usedQuota}</th>
                    <th>{copy.version}</th>
                    <th aria-label={copy.settings} />
                  </tr>
                </thead>
                <tbody>
                  {items.map((a) => {
                    const id = a.agentId;
                    const engine = view.engineAgents.get(id);
                    const showActions =
                      a.enabled &&
                      a.state === "ready" &&
                      !view.installs.has(id) &&
                      (loggingIn(view.states.get(id)) ||
                        view.recovery.has(id) ||
                        (a.terminalLogin &&
                          !["authenticated", "not_required"].includes(
                            engine?.status.login ?? "unknown",
                          )) ||
                        (engine?.status.login === "unauthenticated" &&
                          engine.status.loginMethods.length > 0));
                    return (
                      <tr key={id}>
                        <td>
                          <span className="f ai-name">
                            <Avatar icon={iconOf(a.driverId ?? id)} />
                            {a.color && (
                              <span aria-hidden="true" className="ai-color" data-color={a.color} />
                            )}
                            <b>{a.name}</b>
                          </span>
                          <ErrorLine message={view.errors.get(id)} />
                          <ErrorLine
                            message={
                              a.storage && a.storage !== "encrypted"
                                ? copy.storage[a.storage]
                                : undefined
                            }
                          />
                        </td>
                        <td className="k2">
                          {showActions ? (
                            <AccountButtons view={view} agent={a} />
                          ) : view.busy.has(id) ? (
                            <Loading>{view.busy.get(id)}</Loading>
                          ) : a.state === "ready" && a.enabled ? (
                            account(engine?.status)
                          ) : a.enabled ? (
                            copy.unknown
                          ) : (
                            copy.disabled
                          )}
                        </td>
                        <td>
                          <QuotaRows
                            compact
                            quota={a.enabled && a.state === "ready" ? engine?.quota : undefined}
                          />
                        </td>
                        <td className="n k2">
                          {view.installs.has(id) ? (
                            <Progress view={view} id={id} />
                          ) : (
                            summary(a, engine?.status)
                          )}
                        </td>
                        <td>
                          <Button
                            size="sm"
                            data-agent={id}
                            aria-label={copy.manage(a.name)}
                            onClick={() => {
                              setSelected(id);
                              requestAnimationFrame(() =>
                                document
                                  .querySelector<HTMLButtonElement>(".ai-detail button")
                                  ?.focus(),
                              );
                            }}
                          >
                            {copy.settings}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <UpdateRows view={view} />
          <NetworkProxy
            agents={items
              .filter((a) => a.enabled && a.state === "ready")
              .map((a) => a.driverId ?? a.agentId)}
          />
          <ProjectAgents view={view} />
        </>
      )}
      {adding && <AddDialog view={view} select={setSelected} onClose={() => setAdding(false)} />}
    </div>
  );
}
export default AiSettings;
