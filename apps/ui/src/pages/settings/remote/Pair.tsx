import {
  limitPermission,
  type PairRequest,
  RemotePermission as Permission,
  PermissionMode,
  type RemoteGrant,
  type RemotePermission,
  type RemoteRoute,
  remoteDefaults,
} from "@olivercode/contracts";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useEffectEvent, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useApp } from "../../../app/store.ts";
import { Button, Segmented, Spinner, Toggle } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { permissionLabels } from "../text.ts";
import type { Dialog } from "./Setup.tsx";
import { errors, scopes, w } from "./text.ts";

export function QR({
  busy,
  problem,
  invite,
  mode,
  close,
  refresh,
}: Dialog & {
  invite: { url: string; computerUrl?: string; expiresAt: number };
  mode: RemoteRoute["mode"];
  refresh: () => void;
}) {
  const toast = useToast();
  const [expired, setExpired] = useState(false);
  const [show, setShow] = useState(false);
  const local = mode === "local";
  const { remote } = useClient();
  const [stage, setStage] = useState<string>();
  const renew = useEffectEvent(refresh);
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        setExpired(true);
        renew();
      },
      Math.max(0, invite.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [invite.expiresAt]);
  return (
    <Sheet
      label={w.pair}
      onClose={() => {
        if (!busy) close();
      }}
      className="remote-sheet remote-qr"
    >
      <h3>{expired ? w.expire : local ? w.localPair : w.scan}</h3>
      {!expired && (
        <div className="qrc">
          <QRCodeSVG value={invite.url} size={170} level="M" marginSize={2} title={w.qr} />
        </div>
      )}
      <p>{local ? w.localHint : w.lifetime}</p>
      {!local && (
        <>
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              const result = await remote.check({}).catch(() => undefined);
              setStage(result?.stage ?? "listen_failed");
            }}
          >
            {w.trouble}
          </Button>
          {stage && (
            <div className="remote-check" role="status">
              <b>{checkText[stage] ?? errors[stage] ?? w.checkOff}</b>
              <CheckResult mode={mode} stage={stage} />
            </div>
          )}
        </>
      )}
      {!expired && invite.computerUrl && (
        <Button
          size="sm"
          onClick={() =>
            void navigator.clipboard.writeText(invite.computerUrl ?? "").then(
              () => toast(w.copied),
              () => toast(w.copyFailed),
            )
          }
        >
          {w.copyInvite}
        </Button>
      )}
      {local && !expired && (
        <>
          <Button size="sm" onClick={() => setShow(!show)}>
            {show ? w.hide : w.display}
          </Button>
          {show && (
            <>
              <p>{w.localSafety}</p>
              <div className="path m">{invite.url}</div>
            </>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      <div className="bs">
        <Button disabled={busy} size="lg" onClick={refresh}>
          {w.refresh}
        </Button>
        <Button disabled={busy} size="lg" kind="primary" onClick={close}>
          {w.done}
        </Button>
      </div>
    </Sheet>
  );
}
export const checkText: Record<string, string> = {
  local: w.localHint,
  connected: w.connected,
  visited: w.visited,
  pending: w.checking,
  listening: w.listening,
};
export function CheckResult({ stage, mode }: { stage: string; mode: RemoteRoute["mode"] }) {
  if (stage === "visited") return <div className="remote-advice">{w.visitHelp}</div>;
  if (stage !== "listening") return null;
  if (mode === "tailscale") return <div className="remote-advice">{w.tailHelp}</div>;
  return (
    <ol className="remote-advice">
      <li>{w.sameWifi}</li>
      <li>{w.isolation}</li>
      <li>{w.firewall}</li>
    </ol>
  );
}
type Props = Dialog &
  ({ request: PairRequest; device?: never } | { device: RemoteGrant; request?: never });
export function Permissions({ request, device, busy, problem, run, close }: Props) {
  const { remote } = useClient();
  const tasks = useApp((s) => s.tasks);
  const [permissions, setPermissions] = useState<RemotePermission[]>(
    device?.permissions ?? [...remoteDefaults],
  );
  const [ceiling, setCeiling] = useState<PermissionMode>(device?.ceiling ?? "ask");
  const [screens, setScreens] = useState<string[]>(device?.screens ?? []);
  const [specific, setSpecific] = useState(!!device?.taskIds);
  const [selected, setSelected] = useState(device?.taskIds?.[0] ?? "");
  const choices = [...tasks.values()].filter(
    (t) => !t.sideOf && !t.delegate && (!device?.taskIds || device.taskIds.includes(t.taskId)),
  );
  const title = request ? w.ask(request.name) : device.name;
  function toggle(p: RemotePermission, on: boolean) {
    let next = on ? [...permissions, p] : permissions.filter((i) => i !== p);
    if (p === "respond" && on && !next.includes("details")) next.push("details");
    if (p === "details" && !on) next = next.filter((i) => i !== "respond");
    if (p === "transfer" && on)
      next = Array.from(new Set([...next, "progress" as const, "compose" as const]));
    if ((p === "compose" || p === "progress") && !on) next = next.filter((i) => i !== "transfer");
    if (p === "download" && on && !next.includes("details")) next.push("details");
    if (p === "details" && !on) {
      next = next.filter((i) => i !== "download");
      setScreens([]);
    }
    setPermissions(next);
  }
  function apply(allow: boolean) {
    run(async () => {
      const taskIds = specific ? [selected] : undefined;
      const shown = screens.filter((id) => !specific || id === selected);
      const permitted = permissions.filter(
        (p) => !specific || !["transfer", "preferences"].includes(p),
      );
      if (request)
        await remote.decide({
          requestId: request.requestId,
          allow,
          ceiling,
          permissions: allow ? permitted : [],
          screens: allow ? shown : undefined,
          taskIds: allow ? taskIds : undefined,
        });
      else
        await remote.narrow({
          deviceId: device.deviceId,
          revision: device.revision,
          permissions: permitted,
          screens: shown,
          ceiling,
          taskIds,
        });
      close();
    });
  }
  return (
    <Sheet
      label={title}
      width={450}
      className="remote-sheet"
      onClose={() => {
        if (!busy) {
          if (request) apply(false);
          else close();
        }
      }}
    >
      <h3>
        <bdi>{title}</bdi>
      </h3>
      {request ? (
        <div className="remote-verify">
          <span>{w.verify}</span>
          <b className="n">
            {request.digits.slice(0, 2)} {request.digits.slice(2)}
          </b>
        </div>
      ) : (
        <p>{w.narrow}</p>
      )}
      <div className="gp">
        {Permission.options
          .filter(
            (p) =>
              !["transfer", "download", "preferences"].includes(p) ||
              ((request ?? device).kind === "computer" && (!specific || p === "download")),
          )
          .map((p) => (
            <div key={p} className="sr">
              <span>{scopes[p]}</span>
              <span className="v">
                {device && !device.permissions.includes(p) ? (
                  <span className="k2">{w.off}</span>
                ) : (
                  <Toggle
                    label={scopes[p]}
                    checked={permissions.includes(p)}
                    onChange={(on) => toggle(p, on)}
                  />
                )}
              </span>
            </div>
          ))}
      </div>
      {(request ?? device).kind === "computer" &&
        permissions.includes("details") &&
        !!choices.length && (
          <details>
            <summary>允许看哪些任务的网页画面 · {screens.length}</summary>
            <div className="gp pc-files">
              {choices
                .filter(
                  (t) =>
                    (!specific || selected === t.taskId) &&
                    (!device || device.screens?.includes(t.taskId)),
                )
                .map((t) => (
                  <label className="pc-bar" key={t.taskId}>
                    <input
                      type="checkbox"
                      checked={screens.includes(t.taskId)}
                      onChange={(e) =>
                        setScreens(
                          e.target.checked
                            ? [...screens, t.taskId]
                            : screens.filter((id) => id !== t.taskId),
                        )
                      }
                    />
                    <bdi className="el">{t.title}</bdi>
                  </label>
                ))}
            </div>
          </details>
        )}
      {permissions.includes("compose") && !specific && (
        <div className="sr">
          <span>{w.ceiling}</span>
          <Select
            label={w.ceiling}
            value={permissionLabels[ceiling][0]}
            onChange={setCeiling}
            options={PermissionMode.options
              .filter((p) => !device || limitPermission(p, device.ceiling ?? "ask") === p)
              .map((p) => ({ value: p, label: permissionLabels[p][0] }))}
          />
        </div>
      )}
      {!!choices.length && (
        <div className="remote-scope">
          {!device?.taskIds && (
            <Segmented
              size="sm"
              label={w.select}
              options={[
                { value: "all", label: w.all },
                { value: "one", label: w.one },
              ]}
              value={specific ? "one" : "all"}
              onChange={(v) => setSpecific(v === "one")}
            />
          )}
          {specific && (
            <Select
              label={w.select}
              value={choices.find((t) => t.taskId === selected)?.title || w.select}
              options={choices.map((t) => ({ key: t.taskId, label: t.title, value: t.taskId }))}
              onChange={setSelected}
            />
          )}
        </div>
      )}
      {(permissions.includes("respond") || permissions.includes("compose")) && <p>{w.risk}</p>}
      {permissions.includes("terminal") && <p>{w.terminalRisk}</p>}
      {problem && <p role="alert">{problem}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={() => (request ? apply(false) : close())}>
          {request ? w.deny : w.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={busy || !permissions.length || (specific && !selected)}
          onClick={() => apply(true)}
        >
          {busy && <Spinner />}
          {request ? w.allow : w.save}
        </Button>
      </div>
    </Sheet>
  );
}
