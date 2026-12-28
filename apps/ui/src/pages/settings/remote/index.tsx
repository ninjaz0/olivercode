import {
  type AppClient,
  RemoteApi,
  type RemoteGrant,
  type RemoteStatus,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { errorCode } from "../../../composer/text.ts";
import { showBoard } from "../../../computers/Board.tsx";
import { Connections } from "../../../computers/Connections.tsx";
import {
  Button,
  Empty,
  Icon,
  IconButton,
  Segmented,
  Spinner,
  Toggle,
} from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction } from "../useAction.ts";
import { CheckResult, checkText, Permissions, QR } from "./Pair.tsx";
import { Robot } from "./Robot.tsx";
import { type Dialog, Setup } from "./Setup.tsx";
import { errors, machines, routes, scopes, w } from "./text.ts";
import "./remote.css";

type Result<K extends Exclude<keyof AppClient["remote"], "subscribe">> = Awaited<
  ReturnType<AppClient["remote"][K]>
>;
type Modal =
  | "setup"
  | "quick"
  | "rename"
  | "stop"
  | { invite: Result<"invite"> }
  | { edit: RemoteGrant }
  | { remove: RemoteGrant };
const icons = { desktop: "pc", laptop: "web", server: "cube" } as const;
function lastUsed(at: number) {
  return Date.now() - at < 60000
    ? w.now
    : new Date(at).toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export function RemoteSettings() {
  const { remote } = useClient();
  const { policy } = useSettings();
  const locked =
    policy?.disabled?.some((key) => key === "network" || key === "remote") ||
    (policy?.clients && !policy.clients.includes("remote"));
  const toast = useToast();
  const { busy, run: execute } = useAction(remote, w.failed);
  const [state, setState] = useState<RemoteStatus | null>();
  const [modal, setModal] = useState<Modal>();
  const [problem, setProblem] = useState<string>();
  const [test, setTest] = useState<Result<"check">>();
  const generation = useRef(0);
  const read = useCallback(async () => {
    const key = ++generation.current;
    try {
      const data = await remote.status({});
      if (key === generation.current) setState(data);
    } catch {
      if (key === generation.current) setState(null);
    }
  }, [remote]);
  useEffect(() => {
    const off = remote.subscribe(() => void read());
    void read();
    return () => {
      off();
      generation.current++;
    };
  }, [read, remote]);
  const running = !!state?.route;
  useEffect(() => {
    if (!running) {
      setTest(undefined);
      return;
    }
    // Last use is refreshed without broadcasting a desktop event on every remote call.
    const timer = window.setInterval(() => void read(), 30000);
    return () => clearInterval(timer);
  }, [running, read]);
  const pending = state?.pending;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(
      () => {
        void read();
      },
      Math.max(0, pending.expiresAt - Date.now() + 100),
    );
    return () => clearTimeout(timer);
  }, [read, pending]);
  const inviting = typeof modal === "object" && "invite" in modal;
  useEffect(() => {
    if (inviting && state?.problem && !running) setModal(undefined);
  }, [inviting, state?.problem, running]);
  useEffect(() => {
    if (inviting)
      return () => {
        void remote.cancel({}).catch(() => {});
      };
  }, [inviting, remote]);
  const open = (m?: Modal) => {
    setProblem(undefined);
    setModal(m);
  };
  const close = () => open();
  function run(work: () => Promise<void>) {
    void execute(async () => {
      setProblem(undefined);
      try {
        await work();
      } catch (e) {
        setProblem(errors[errorCode(e)] ?? w.failed);
      }
      await read();
    });
  }
  async function showCode() {
    open({ invite: await remote.invite({}) });
  }
  function invite() {
    run(showCode);
  }
  function copy(value: string) {
    void navigator.clipboard.writeText(value).then(
      () => toast(w.copied),
      () => toast(w.copyFailed),
    );
  }
  if (state === undefined)
    return (
      <Empty>
        <Spinner /> {w.loading}
      </Empty>
    );
  if (!state)
    return (
      <Empty>
        {w.readFailed} <Button onClick={() => void read()}>{w.retry}</Button>
      </Empty>
    );
  const { route, origin, devices } = state;
  const dialog = { busy, problem, close, run };
  const description = test ? (checkText[test.stage] ?? errors[test.stage] ?? w.checkOff) : "";
  const removing = typeof modal === "object" && "remove" in modal ? modal.remove : undefined;
  return (
    <div className="remote-host">
      <div className="gp">
        <div className="sr">
          <span className="remote-icon">
            <Icon name={icons[state.icon]} />
          </span>
          <span>
            <b>{state.name}</b>
            <small>
              {w.thisDevice} · {machines[state.icon]}
            </small>
          </span>
          <span className="v">
            {route && (
              <span className="remote-status">
                <span className="live" />
                {w.active}
              </span>
            )}
            <IconButton
              icon="pen"
              size="sm"
              label={w.edit}
              disabled={busy}
              onClick={() => open("rename")}
            />
          </span>
        </div>
        <div className="sr">
          <span>
            {w.enable}
            {locked && <small>由组织设置{policy?.support && ` · ${policy.support}`}</small>}
            {route && (
              <small>
                {routes[route.mode]} · {route.port}
              </small>
            )}
          </span>
          <span className="v">
            {busy && <Spinner />}
            {!route && !locked && (
              <Button size="sm" kind="primary" disabled={busy} onClick={() => open("quick")}>
                <Icon name="phone" size="s" />
                {w.pair}
              </Button>
            )}
            {locked && !route ? (
              <Icon name="lock" />
            ) : (
              <Toggle
                checked={!!route}
                label={w.enable}
                onChange={(on) => {
                  if (!busy) open(on ? "setup" : "stop");
                }}
              />
            )}
          </span>
        </div>
        {route && origin && (
          <>
            <div className="sr">
              <span>
                {w.address}
                <small className="remote-url m">{origin}</small>
              </span>
              <span className="v">
                <IconButton icon="copy" label={w.copy} size="sm" onClick={() => copy(origin)} />
                <Button size="sm" kind="primary" disabled={busy} onClick={invite}>
                  <Icon name="phone" size="s" />
                  {route.mode === "local" ? w.localPair : w.pair}
                </Button>
              </span>
            </div>
            <div className="sr">
              <span>
                {w.check}
                {test && <small role="status">{description}</small>}
              </span>
              <span className="v">
                {test && (
                  <Button
                    size="sm"
                    onClick={() =>
                      copy(
                        `${w.title} · ${routes[route.mode]} · ${description} · ${w.trace} ${test.traceId}`,
                      )
                    }
                  >
                    {w.copyCheck}
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => run(async () => setTest(await remote.check({})))}
                >
                  {w.test}
                </Button>
              </span>
            </div>
            {test && <CheckResult stage={test.stage} mode={route.mode} />}
          </>
        )}
      </div>
      <Connections name={state.name} show={() => showBoard()} />
      <Robot />
      {state.problem && (
        <p role="alert" className="remote-feedback">
          {errors[state.problem] ?? w.stopped}
        </p>
      )}
      {problem && !modal && !pending && (
        <p className="remote-feedback" role="alert">
          {problem}
        </p>
      )}
      {(route || devices.length > 0) && (
        <>
          <h5>{w.devices}</h5>
          <div className="gp">
            {!devices.length && <div className="sr k2">{w.none}</div>}
            {devices.map((d) => (
              <div className="sr" key={d.deviceId}>
                <span className="remote-icon">
                  <Icon name={d.kind === "phone" ? "phone" : "pc"} />
                </span>
                <span className="remote-device">
                  <bdi>{d.name}</bdi>{" "}
                  <small>
                    {w.last} · {lastUsed(d.lastUsed)} ·{" "}
                    {d.permissions.map((p) => scopes[p]).join("、") || w.empty}
                    {d.taskIds && ` · ${w.one}`}
                  </small>
                </span>
                <span className="v">
                  <Button size="sm" disabled={busy} onClick={() => open({ edit: d })}>
                    {w.permissions}
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => open({ remove: d })}>
                    {d.kind === "phone" ? w.phone : w.computer}
                  </Button>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {pending ? (
        <Permissions key={pending.requestId} {...dialog} request={pending} />
      ) : modal === "setup" || modal === "quick" ? (
        <Setup
          {...dialog}
          noTunnel={policy?.disabled?.includes("tunnel")}
          quick={modal === "quick"}
          showCode={showCode}
        />
      ) : modal === "rename" ? (
        <Rename state={state} {...dialog} />
      ) : route && inviting ? (
        <QR
          {...dialog}
          key={modal.invite.expiresAt}
          invite={modal.invite}
          mode={route.mode}
          refresh={invite}
        />
      ) : typeof modal === "object" && "edit" in modal ? (
        <Permissions device={modal.edit} {...dialog} />
      ) : null}
      {!pending && (modal === "stop" || removing) && (
        <Confirm
          info={
            removing
              ? { title: w.confirm(removing), confirm: w.revoke, body: w.disconnect, danger: true }
              : { title: w.stop, confirm: w.stop, body: w.stopHint, danger: true }
          }
          busy={busy}
          onClose={close}
          onConfirm={() =>
            run(async () => {
              if (removing) await remote.revoke({ deviceId: removing.deviceId });
              else {
                await remote.disable({});
                setTest(undefined);
              }
              close();
            })
          }
        >
          {problem && <p role="alert">{problem}</p>}
        </Confirm>
      )}
    </div>
  );
}

function Rename({ state, run, busy, problem, close }: Dialog & { state: RemoteStatus }) {
  const { remote } = useClient();
  const [name, setName] = useState(state.name);
  const [icon, setIcon] = useState(state.icon);
  const valid = RemoteApi.methods.rename.input.safeParse({ name, icon }).success;
  return (
    <Sheet
      label={w.edit}
      className="remote-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{w.edit}</h3>
      <div className="remote-form">
        <label className="remote-field">
          {w.name}
          <input
            maxLength={64}
            value={name}
            placeholder={w.nameHint}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <Segmented
          label={w.icon}
          wide
          value={icon}
          onChange={setIcon}
          options={Object.entries(machines).map(([key, label]) => ({
            value: key as RemoteStatus["icon"],
            label,
          }))}
        />
        {(!valid || problem) && <p role="alert">{valid ? problem : errors.invalid_name}</p>}
      </div>
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {w.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={busy || !valid}
          onClick={() =>
            run(async () => {
              await remote.rename({ name, icon });
              close();
            })
          }
        >
          {w.save}
        </Button>
      </div>
    </Sheet>
  );
}
