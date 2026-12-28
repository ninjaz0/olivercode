import {
  type Computer,
  type ComputerRoute,
  ComputerSettings,
  RemoteApi,
} from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Icon, IconButton, Segmented, Spinner, Toggle } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { machines } from "../pages/settings/remote/text.ts";
import { Preferences } from "./Preferences.tsx";
import { useComputers, useOperation } from "./state.tsx";
import { badge, last, w } from "./text.ts";

const icons = { desktop: "pc", laptop: "web", server: "cube" } as const;
export function Connect({ initial, close }: { initial: string; close: () => void }) {
  const { computers } = useClient();
  const [name, rename] = useState(initial),
    [input, write] = useState(""),
    [ssh, alias] = useState(""),
    [via, select] = useState("direct");
  const { run, busy, error } = useOperation();
  const valid =
    RemoteApi.methods.rename.input.shape.name.safeParse(name).success &&
    input.trim() &&
    (via === "direct" || ssh.trim());
  return (
    <Sheet
      label={w.join}
      width={470}
      className="remote-sheet pc-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{w.join}</h3>
      <div className="remote-form">
        <Segmented
          label={w.routes}
          wide
          value={via}
          onChange={select}
          options={[
            { value: "direct", label: w.direct },
            { value: "ssh", label: "SSH" },
          ]}
        />
        <p>{via === "direct" ? w.hint : w.sshHint}</p>
        <input
          type="password"
          autoComplete="off"
          aria-label={w.invite}
          placeholder={w.invite}
          value={input}
          onChange={(e) => write(e.currentTarget.value)}
        />
        {via === "ssh" && (
          <label className="remote-field">
            {w.ssh}
            <input value={ssh} onChange={(e) => alias(e.currentTarget.value)} />
          </label>
        )}
        <label className="remote-field">
          {w.name}
          <input value={name} maxLength={64} onChange={(e) => rename(e.currentTarget.value)} />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {w.cancel}
        </Button>
        <Button
          disabled={busy || !valid}
          kind="primary"
          onClick={() =>
            run(async () => {
              await computers.connect({
                invite: input.trim(),
                name,
                ssh: via === "ssh" ? ssh.trim() : undefined,
              });
              close();
            }, w.noRoute)
          }
        >
          {busy && <Spinner />}
          {w.link}
        </Button>
      </div>
    </Sheet>
  );
}
function Edit({ p, close }: { p: Computer; close: () => void }) {
  const { computers } = useClient(),
    toast = useToast();
  const [identification, identify] = useState<NonNullable<Computer["identification"]>>(
    p.identification ?? "code",
  );
  const [weight, setWeight] = useState<NonNullable<Computer["weight"]>>(p.weight ?? "normal");
  const [name, rename] = useState(p.name),
    [icon, pick] = useState(p.icon),
    [pinned, pin] = useState(p.pinned);
  const [routes, set] = useState(() => p.routes.map((r) => ({ ...r, key: crypto.randomUUID() })));
  const [removing, ask] = useState(false);
  const { run, busy, error } = useOperation();
  const value = ComputerSettings.safeParse({
    name,
    icon,
    pinned,
    weight,
    identification,
    hostId: p.hostId,
    routes: routes.map(({ origin, ssh }) => ({ origin, ssh })),
  });
  return (
    <Sheet label={w.edit} width={550} className="remote-sheet pc-sheet" onClose={close}>
      <h3>
        {w.edit} · {badge(p)}
      </h3>
      <div className="remote-form">
        <label className="remote-field">
          {w.nick}
          <input value={name} maxLength={64} onChange={(e) => rename(e.currentTarget.value)} />
        </label>
        <Segmented
          label={w.icon}
          wide
          value={icon}
          onChange={pick}
          options={Object.entries(machines).map(([v, label]) => ({
            value: v as Computer["icon"],
            label,
          }))}
        />
        <div className="remote-field">
          {w.pin}
          <Toggle checked={pinned} onChange={pin} label={w.pin} />
        </div>
        <div className="remote-field">
          {w.identify}
          <Segmented
            size="sm"
            label={w.identify}
            value={identification}
            options={[
              { value: "code", label: w.code },
              { value: "kind", label: w.kind },
            ]}
            onChange={identify}
          />
        </div>
        <div className="remote-field">
          {w.weight}
          <Segmented
            size="sm"
            label={w.weight}
            value={weight}
            options={[
              { value: "high", label: "优先" },
              { value: "normal", label: "普通" },
              { value: "low", label: "靠后" },
              { value: "manual", label: "仅手动" },
            ]}
            onChange={setWeight}
          />
        </div>
        <div className="remote-field">
          <b>{w.routes}</b>
          <Button
            size="sm"
            disabled={routes.length >= 12}
            onClick={() => set([...routes, { origin: "", key: crypto.randomUUID() }])}
          >
            {w.add}
          </Button>
        </div>
        {routes.map((r, i) => {
          const change = (patch: Partial<ComputerRoute>) =>
            set(routes.map((a) => (a === r ? { ...a, ...patch } : a)));
          return (
            <div className="pc-bar" key={r.key}>
              <input
                className="pc-flex"
                aria-label={w.routes + (i + 1)}
                value={r.origin}
                onChange={(e) => change({ origin: e.currentTarget.value })}
              />
              <input
                className="pc-alias"
                aria-label={w.ssh + (i + 1)}
                placeholder={w.ssh}
                value={r.ssh ?? ""}
                onChange={(e) => change({ ssh: e.currentTarget.value || undefined })}
              />
              <Button
                size="sm"
                disabled={!i}
                onClick={() => set([r, ...routes.filter((a) => a !== r)])}
              >
                {w.top}
              </Button>
              <IconButton
                label={w.del}
                disabled={routes.length === 1}
                icon="x"
                onClick={() => set(routes.filter((a) => a !== r))}
              />
            </div>
          );
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        <Button kind="danger" onClick={() => ask(true)}>
          {w.forget}
        </Button>
        <Button
          onClick={() =>
            run(async () => {
              await navigator.clipboard.writeText(p.traceId);
              toast(w.copied);
            })
          }
        >
          {w.trace}
        </Button>
        <Button
          kind="primary"
          disabled={!value.success || busy}
          onClick={() =>
            run(async () => {
              if (value.success) {
                await computers.edit(value.data);
                close();
              }
            })
          }
        >
          {w.ok}
        </Button>
      </div>
      {removing && (
        <Sheet label={w.remove} onClose={() => ask(false)}>
          <h3>{w.remove}</h3>
          <p>{w.removeHint}</p>
          <div className="bs">
            <Button onClick={() => ask(false)}>{w.cancel}</Button>
            <Button
              kind="danger"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const result = await computers.forget({ hostId: p.hostId });
                  if (!result.revoked) toast(w.removeFailed);
                  close();
                })
              }
            >
              {w.forget}
            </Button>
          </div>
        </Sheet>
      )}
    </Sheet>
  );
}
export function Connections({ name, show }: { name: string; show?: () => void }) {
  const client = useClient(),
    toast = useToast();
  const [unknown, mark] = useState("");
  const { computers, controller, nextController, automatic } = useComputers();
  const [modal, open] = useState<Computer | "add">();
  const { run, busy, error } = useOperation();
  const close = () => open(undefined);
  return (
    <div className="gp pc-settings">
      <div className="sr">
        <b>{w.manage}</b>
        <span className="v">
          {!!computers.length && <Preferences />}
          {show && !!computers.length && (
            <Button size="sm" onClick={show}>
              {w.all}
            </Button>
          )}
          <Button size="sm" onClick={() => open("add")}>
            <Icon name="plus" size="s" />
            {w.join}
          </Button>
        </span>
      </div>
      {computers.map((p) => (
        <div className="sr" key={p.hostId}>
          <span className="remote-icon">
            <Icon name={icons[p.icon]} />
          </span>
          <span className="pc-flex">
            <bdi>{badge(p)}</bdi>
            <small>
              {last(p)}
              {p.status === "online" && (p.temporary ? ` · ${w.temporary}` : "")}
              {p.reliability !== undefined && ` · 近期在线 ${Math.round(p.reliability * 100)}%`}
              {p.via !== undefined && ` · ${p.routes[p.via]?.ssh ?? p.routes[p.via]?.origin}`}
            </small>
            {p.unconfirmed?.map((commandId) => (
              <div key={commandId}>
                <Button
                  size="sm"
                  disabled={busy || p.status !== "online"}
                  onClick={() =>
                    run(async () => {
                      if (unknown === commandId) {
                        await client.computers.checked({ hostId: p.hostId, commandId });
                        mark("");
                        return;
                      }
                      const r = await client.computers.visit({
                        hostId: p.hostId,
                        call: { type: "receipt", commandId },
                      });
                      if (r.type === "receipt" && r.status === "unknown") {
                        mark(commandId);
                        toast(w.uncertain);
                      } else
                        toast(
                          r.type === "receipt" && ["accepted", "done"].includes(r.status)
                            ? w.reported
                            : w.rejected,
                        );
                    })
                  }
                >
                  {unknown === commandId ? w.checked : w.receipt} · {commandId.slice(0, 6)}
                </Button>
              </div>
            ))}
          </span>
          <span className="v">
            {p.digits && (
              <span className="pc-digits">
                {w.match} <b>{p.digits}</b>
              </span>
            )}
            {p.status !== "online" && !p.digits && !["revoked", "denied"].includes(p.status) && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => run(() => client.computers.refresh({ hostId: p.hostId }))}
              >
                {w.refresh}
              </Button>
            )}
            {p.digits || ["revoked", "denied"].includes(p.status) ? (
              <IconButton
                icon="x"
                label={w.forget}
                onClick={() => run(() => client.computers.forget({ hostId: p.hostId }))}
              />
            ) : (
              <IconButton label={w.edit} icon="more" onClick={() => open(p)} />
            )}
          </span>
        </div>
      ))}
      {!!computers.length && (
        <div className="sr">
          {w.automatic}
          <span className="v">
            <Toggle
              label={w.automatic}
              checked={!!automatic}
              onChange={(enabled) => run(() => client.computers.automatic({ enabled }))}
            />
          </span>
        </div>
      )}
      <div className="sr">
        <span>
          {w.controller}
          <small>{controller !== nextController ? w.restart : w.controllerHint}</small>
        </span>
        <span className="v">
          <Toggle
            label={w.controller}
            checked={nextController}
            onChange={(enabled) => run(() => client.computers.controller({ enabled }))}
          />
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
      {modal === "add" ? (
        <Connect initial={name} close={close} />
      ) : (
        modal && <Edit p={modal} close={close} />
      )}
    </div>
  );
}
