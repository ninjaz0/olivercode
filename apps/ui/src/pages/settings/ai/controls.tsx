import type { AgentStatus, AppClient, SetupAgent } from "@olivercode/contracts";
import { type ReactNode, useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Done, Icon, Meter, Spinner } from "../../../kit/basic.tsx";
import type { IconName } from "../../../kit/icons.ts";
import { Sheet } from "../../../kit/overlay.tsx";
import { openAgent } from "./login.ts";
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
  items,
  onClose,
  onConfirm,
}: {
  items: SetupAgent[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { setup } = useClient();
  const [plans, setPlans] = useState<Plan[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    if (attempt > 0) setFailed(false);
    void Promise.all(items.map(({ agentId }) => setup.installPlan({ agentId }))).then(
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
  }, [items, setup, attempt]);
  return (
    <Sheet label={copy.plan} width={480} onClose={onClose} className="ai-sheet">
      <h3>{copy.plan}</h3>
      {failed ? (
        <ErrorLine message={copy.failedPlan} retry={() => setAttempt((n) => n + 1)} />
      ) : !plans ? (
        <Loading>{copy.checking}</Loading>
      ) : (
        plans.map((plan, i) => (
          <div key={plan.source} className="ai-plan">
            <b>{items[i]?.name}</b>
            <div className="fg">
              <span>{copy.source}</span>
              <span className="m">{plan.source}</span>
            </div>
            <div className="fg">
              <span>{copy.command}</span>
              <span className="m">{plan.command}</span>
            </div>
            {plan.note && <p>{plan.note}</p>}
          </div>
        ))
      )}
      <div className="bs">
        <Button size="lg" onClick={onClose}>
          {copy.cancel}
        </Button>
        <Button disabled={!plans} size="lg" kind="primary" onClick={onConfirm}>
          {items.length > 1
            ? copy.updateAll
            : items[0]?.state === "missing"
              ? copy.install
              : copy.update}
        </Button>
      </div>
    </Sheet>
  );
}
export function InstallButton({
  view,
  items,
  all,
}: {
  view: View;
  items: SetupAgent[];
  all?: boolean;
}) {
  const [selection, setSelection] = useState<SetupAgent[]>();
  const first = items[0];
  if (!first) return null;
  const label = all ? copy.updateAll : first.state === "missing" ? copy.install : copy.update;
  return (
    <>
      <Button
        size="sm"
        disabled={items.some((a) => view.busy.has(a.agentId) || view.installs.has(a.agentId))}
        onClick={() => setSelection(items)}
      >
        {label}
      </Button>
      {selection && (
        <PlanDialog
          items={selection}
          onClose={() => setSelection(undefined)}
          onConfirm={() => {
            setSelection(undefined);
            void view.install(selection);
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
  const [chooser, setChooser] = useState(false);
  const busy = view.busy.get(id);
  const attempt = view.states.get(id);
  const recovery = view.recovery.get(id);
  const login = (methodId: string) => {
    setChooser(false);
    view.startLogin(id, methodId);
  };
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
    if (agent.source === "builtin" && !agent.pathChosen)
      return <InstallButton view={view} items={[agent]} />;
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
  if (!status || view.errors.get(id) === copy.failedInspect) return recheck;
  if (status.login === "authenticated" || status.login === "not_required") {
    if (chooseProgram)
      return status.login === "authenticated" && status.capabilities.logout ? (
        <Button size="sm" onClick={() => void view.perform(id, "logout")}>
          {copy.logout}
        </Button>
      ) : null;
    return (
      <span className="f gr ai-gap">
        <Done />
        {account(status)}
      </span>
    );
  }
  const methods = status.loginMethods;
  const first = methods[0];
  if (!first && chooseProgram && status.login === "unknown") return recheck;
  if (!first)
    return (
      <>
        {status.login === "unauthenticated" ? copy.loginElsewhere : copy.loginUnknown}
        {recheck}
      </>
    );
  return (
    <>
      <Button
        size="sm"
        kind="primary"
        onClick={() => (methods.length === 1 ? login(first.id) : setChooser(true))}
      >
        {copy.login}
      </Button>
      {chooser && (
        <Sheet
          label={copy.chooseLogin}
          width={400}
          className="ai-sheet"
          onClose={() => setChooser(false)}
        >
          <h3>{copy.chooseLogin}</h3>
          {methods.map(({ id, name }) => (
            <button className="pk" type="button" key={id} onClick={() => login(id)}>
              <span className="el">{name}</span>
              <span className="sp" />
              <Icon name="cr" size="s" />
            </button>
          ))}
          <div className="bs">
            <Button size="lg" onClick={() => setChooser(false)}>
              {copy.cancel}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
