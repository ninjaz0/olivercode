import type { AgentStatus, AppClient, SetupAgent } from "@olivercode/contracts";
import { type ReactNode, useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Done, Icon, Meter, Spinner } from "../../../kit/basic.tsx";
import type { IconName } from "../../../kit/icons.ts";
import { Sheet } from "../../../kit/overlay.tsx";
import { LoginDialog } from "./LoginDialog.tsx";
import { loginMethod, openAgent } from "./login.ts";
import { copy } from "./text.ts";
import type { View } from "./useSetup.ts";
import "./setup.css";

export const iconOf = (id: string): IconName => {
  switch (id) {
    case "codex":
    case "claude":
    case "anti":
    case "buddy":
    case "trae":
      return id;
    default:
      return "cube";
  }
};
export function Avatar({ icon, large }: { icon: IconName; large?: boolean }) {
  return (
    <span className={large ? "av lg" : "av"}>
      <Icon name={icon} size={large ? "l" : undefined} />
    </span>
  );
}
export function Loading({ children }: { children: ReactNode }) {
  return (
    <span className="f k2 ai-gap" role="status">
      <Spinner />
      {children}
    </span>
  );
}
export function ErrorLine({ message, retry }: { message?: string; retry?: () => void }) {
  return message ? (
    <div className="f rd ai-error" role="alert">
      <span>{message}</span>
      {retry && (
        <Button size="sm" onClick={retry}>
          {copy.retry}
        </Button>
      )}
    </div>
  ) : null;
}
export function summary(agent: SetupAgent, status?: AgentStatus) {
  if (!agent.enabled) return copy.disabled;
  if (agent.state === "outdated")
    return [
      agent.version,
      copy.outdated,
      agent.minimumVersion && copy.required(agent.minimumVersion),
    ]
      .filter(Boolean)
      .join("，");
  if (agent.state !== "ready") return copy[agent.state];
  if (status?.installed === false) return copy.broken;
  if (agent.update?.state === "available")
    return `${agent.version} · ${copy.updateState.available} ${agent.latestVersion}`;
  if (agent.update)
    return [agent.version, copy.updateState[agent.update.state]].filter(Boolean).join(" · ");
  return agent.version ?? copy.unknown;
}
export function account(status?: AgentStatus) {
  switch (status?.login) {
    case "authenticated":
      return copy.loggedIn;
    case "not_required":
      return copy.noLogin;
    case "unauthenticated":
      return copy.loggedOut;
    default:
      return copy.loginUnknown;
  }
}

type Plan = Awaited<ReturnType<AppClient["setup"]["installPlan"]>>;
function PlanDialog({
  label,
  items,
  onClose,
  onConfirm,
}: {
  label: string;
  items: SetupAgent[];
  onClose: () => void;
  onConfirm: (plans: Plan[]) => void;
}) {
  const { setup } = useClient();
  const options = items.length === 1 ? items[0]?.registryVersions : undefined;
  const [version, choose] = useState(options?.find((v) => v !== items[0]?.version));
  const [plans, setPlans] = useState<Plan[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    if (attempt > 0) setFailed(false);
    void Promise.all(items.map(({ agentId }) => setup.installPlan({ agentId, version }))).then(
      (data) => {
        if (alive) setPlans(data);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [items, setup, attempt, version]);
  return (
    <Sheet label={copy.plan} width={480} onClose={onClose} className="ai-sheet">
      <h3>{copy.plan}</h3>
      {options && options.length > 1 && (
        <label className="fg">
          <span>安装版本</span>
          <select
            className="fld"
            value={version}
            onChange={(e) => {
              setPlans(undefined);
              setFailed(false);
              choose(e.target.value);
            }}
          >
            {options.map((v) => (
              <option key={v} value={v} disabled={v === items[0]?.version}>
                {v}
                {v === items[0]?.version ? "（已安装）" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {failed ? (
        <ErrorLine message={copy.failedPlan} retry={() => setAttempt((n) => n + 1)} />
      ) : !plans ? (
        <Loading>{copy.checking}</Loading>
      ) : (
        plans.map((plan, i) => (
          <div key={plan.source} className="ai-plan">
            <b>
              {plan.name ?? items[i]?.name} {plan.version}
            </b>
            <div className="fg">
              <span>{copy.source}</span>
              <span className="m">{plan.source}</span>
            </div>
            <div className="fg">
              <span>{copy.command}</span>
              <span className="m">{plan.command}</span>
            </div>
            {plan.platform && (
              <span>
                {copy.platform} · {plan.platform}
              </span>
            )}
            {plan.integrity && (
              <>
                <span>{copy.digest}</span>
                <span className="m">{plan.integrity}</span>
              </>
            )}
            {plan.launch && (
              <div className="fg">
                <span>{copy.launch}</span>
                <span className="m">{plan.launch}</span>
              </div>
            )}
            {plan.integrity && <span className="k3">{copy.pinned}</span>}
            {plan.note && <p>{plan.note}</p>}
          </div>
        ))
      )}
      <div className="bs">
        <Button size="lg" onClick={onClose}>
          {copy.cancel}
        </Button>
        <Button
          disabled={!plans}
          size="lg"
          kind="primary"
          onClick={() => plans && onConfirm(plans)}
        >
          {label}
        </Button>
      </div>
    </Sheet>
  );
}
export const canInstall = (a: SetupAgent) =>
  a.enabled &&
  (a.update?.canUpdate ||
    (a.state === "ready" && (a.registryVersions?.length ?? 0) > 1) ||
    (a.state === "missing" &&
      !a.pathChosen &&
      (a.agentId.startsWith("custom-registry-") ||
        ["codex", "claude", "anti", "buddy", "trae"].includes(a.driverId ?? a.agentId))));
export function InstallButton({
  view,
  items,
  all,
  batch,
}: {
  view: View;
  items: SetupAgent[];
  all?: boolean;
  batch?: boolean;
}) {
  const [selection, setSelection] = useState<SetupAgent[]>();
  const first = items[0];
  if (batch && view.batchActive)
    return (
      <Button size="sm" onClick={view.endBatch}>
        停止后续设置
      </Button>
    );
  if (!first || !items.every(canInstall) || (batch && items.length < 2)) return null;
  const label = batch
    ? "安装并依次登录"
    : all
      ? copy.updateAll
      : first.state === "missing"
        ? copy.install
        : first.registryVersions?.length
          ? "切换版本"
          : copy.update;
  return (
    <>
      <Button
        size="sm"
        disabled={
          view.batchActive ||
          items.some((a) => view.busy.has(a.agentId) || view.installs.has(a.agentId))
        }
        onClick={() => setSelection(items)}
      >
        {label}
      </Button>
      {selection && (
        <PlanDialog
          label={label}
          items={selection}
          onClose={() => setSelection(undefined)}
          onConfirm={(plans) => {
            setSelection(undefined);
            if (batch) void view.setupBatch(selection, plans);
            else void view.install(selection, plans);
          }}
        />
      )}
    </>
  );
}

export function Progress({ view, id }: { view: View; id: string }) {
  const { setup } = useClient();
  const run = view.installs.get(id);
  const [stopping, setStopping] = useState(false);
  if (!run) return null;
  return (
    <span className="f ai-gap" role="status">
      {run.phase === "downloading" && run.percent ? (
        <>
          <Meter percent={run.percent} width={84} />
          <span className="n">{run.percent}%</span>
        </>
      ) : (
        <Loading>{run.phase === "downloading" ? copy.downloading : copy.installing}</Loading>
      )}
      <Button
        size="sm"
        disabled={stopping}
        onClick={async () => {
          setStopping(true);
          try {
            await setup.cancelInstall({ runId: run.runId });
          } catch {
            view.error(id, copy.failedStop);
          } finally {
            setStopping(false);
          }
        }}
      >
        {copy.cancel}
      </Button>
    </span>
  );
}

export function AccountButtons({
  view,
  agent,
  chooseProgram,
}: {
  view: View;
  agent: SetupAgent;
  chooseProgram?: () => void;
}) {
  const { agentId: id } = agent;
  const status = view.engineAgents.get(id)?.status;
  const busy = view.busy.get(id);
  const attempt = view.states.get(id);
  const recovery = view.recovery.get(id);
  if (attempt?.state === "terminal")
    return (
      <>
        <Loading>{copy.loggingIn}</Loading>
        <LoginDialog name={agent.name} attempt={attempt} />
      </>
    );
  if (view.installs.has(id)) return <Progress view={view} id={id} />;
  if (attempt?.state === "pending")
    return (
      <span className="f ai-gap">
        <Loading>{copy.loggingIn}</Loading>
        <Button size="sm" disabled={attempt.cancelling} onClick={() => void view.logins.cancel(id)}>
          {copy.cancel}
        </Button>
      </span>
    );
  if (busy) return <Loading>{busy}</Loading>;
  if (!agent.enabled)
    return (
      <Button
        size="sm"
        onClick={() =>
          void view.act(id, copy.checking, copy.failedSave, () =>
            view.configure({ agentId: id, enabled: true }),
          )
        }
      >
        {copy.enable}
      </Button>
    );
  if (agent.state !== "ready") {
    if (canInstall(agent)) return <InstallButton view={view} items={[agent]} />;
    return (
      <Button size="sm" onClick={() => void view.load(true)}>
        {copy.check}
      </Button>
    );
  }
  if (recovery || status?.installed === false) {
    const missing = !recovery || recovery.next === "settings";
    return (
      <Button
        size="sm"
        onClick={missing ? (chooseProgram ?? (() => openAgent(id))) : recovery.retry}
      >
        {missing ? (chooseProgram ? copy.chooseLocation : copy.openSettings) : recovery.label}
      </Button>
    );
  }
  const recheck = (
    <Button size="sm" onClick={() => void view.inspect(agent)}>
      {copy.check}
    </Button>
  );
  if (!agent.terminalLogin && (!status || view.errors.get(id) === copy.failedInspect))
    return recheck;
  if (status?.login === "authenticated" || status?.login === "not_required") {
    if (chooseProgram) {
      const method = loginMethod(agent.terminalLogin, status, agent.loginMethod);
      return status.login === "authenticated" ? (
        <>
          {method && (
            <Button size="sm" onClick={() => view.startLogin(id, method)}>
              {copy.loginAgain}
            </Button>
          )}
          {status.capabilities.logout && (
            <Button size="sm" onClick={() => void view.perform(id, "logout")}>
              {copy.logout}
            </Button>
          )}
        </>
      ) : null;
    }
    return (
      <span className="f gr ai-gap">
        <Done />
        {account(status)}
      </span>
    );
  }
  const method = loginMethod(agent.terminalLogin, status, agent.loginMethod);
  if (!method) {
    if (chooseProgram && status?.login === "unknown") return recheck;
    return (
      <>
        {status?.login === "unauthenticated" ? copy.loginElsewhere : copy.loginUnknown}
        {recheck}
      </>
    );
  }
  return (
    <Button size="sm" kind="primary" onClick={() => view.startLogin(id, method)}>
      {copy.login}
    </Button>
  );
}
