import type { AppClient, OutsideApp } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Dialog } from "../../../app/Dialog.tsx";
import { useApp } from "../../../app/store.ts";
import { Button, Segmented, Spinner } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { useAction } from "../useAction.ts";
import { outsideText as s, w } from "./text.ts";

function useApplications() {
  const { outside } = useClient();
  const [data, set] = useState<Awaited<ReturnType<AppClient["outside"]["status"]>> | null>();
  const retry = useRef(() => {});
  useEffect(() => {
    let seq = 0;
    function update() {
      const n = ++seq;
      void outside.status({}).then(
        (v) => {
          if (n === seq) set(v);
        },
        () => {
          if (n === seq) set(null);
        },
      );
    }
    retry.current = update;
    const off = outside.subscribe(update);
    update();
    return () => {
      seq++;
      off();
    };
  }, [outside]);
  return { outside, data, refresh: () => retry.current() };
}
export function OutsideConsent() {
  const { data } = useApplications();
  const pending = data?.grants.find((g) => g.client && !g.permission && g.expiresAt > Date.now());
  return pending && !data?.disabled ? <Consent key={pending.id} app={pending} /> : null;
}
// Without `close` this is the first request, where cancelling refuses the app.
function Consent({ app, close }: { app: OutsideApp; close?: () => void }) {
  const { outside } = useClient();
  const { busy, run } = useAction(outside, s.failed);
  const projects = useApp((st) => st.projects);
  const options = [...projects.values()]
    .filter((p) => p.trusted && !p.missing)
    .map(({ projectDir }) => ({ label: projectDir, value: projectDir }));
  if (options.length > 1) options.unshift({ label: s.all, value: "" });
  const [selected, select] = useState(app.projectDir ?? "");
  const projectDir = options.some((o) => o.value === selected)
    ? selected
    : (options[0]?.value ?? "");
  const [days, setDays] = useState(7);
  const [permission, change] = useState<"read" | "operate">(app.permission ?? "read");
  return (
    <Dialog
      title={close ? app.name : s.request(app.name)}
      body={s.identity(app.client ?? "")}
      busy={busy}
      disabled={!options.some((o) => o.value === projectDir)}
      cancel={close ? undefined : s.deny}
      confirm={close ? s.renew : s.allow}
      onClose={close ?? (() => void run(() => outside.revoke({ id: app.id })))}
      onConfirm={() =>
        void run(async () => {
          await outside.decide({
            id: app.id,
            permission,
            projectDir: projectDir || undefined,
            days,
          });
          close?.();
        })
      }
    >
      <div className="oc-outside">
        {options.length > 0 ? (
          <Select
            label={w.project}
            value={projectDir || s.all}
            options={options}
            onChange={select}
          />
        ) : (
          <p>{s.noProject}</p>
        )}
        <Segmented<"read" | "operate">
          wide
          label={s.scope}
          value={permission}
          onChange={change}
          options={[
            { value: "read", label: s.read },
            { value: "operate", label: s.operate },
          ]}
        />
        <p>{permission === "read" ? s.readHint : s.operateHint}</p>
        <Select
          label={s.days}
          value={s.duration(days)}
          options={Array.from({ length: 30 }, (_, i) => ({
            label: s.duration(i + 1),
            value: i + 1,
          }))}
          onChange={setDays}
        />
      </div>
    </Dialog>
  );
}
export function OutsideSettings() {
  const { outside, data, refresh } = useApplications();
  const { busy, run } = useAction(outside, s.failed);
  const [open, show] = useState(false);
  const [editing, edit] = useState<OutsideApp>();
  const [name, rename] = useState("");
  const [config, setConfig] = useState("");
  const toast = useToast();
  function close() {
    show(false);
    rename("");
    setConfig("");
  }
  return (
    <>
      <div className="gp oc-outside-list">
        <div className="sr">
          <span>{s.title}</span>
          <span className="v">
            {!data ? (
              data === null ? (
                <Button size="sm" onClick={refresh}>
                  {w.retry}
                </Button>
              ) : (
                <Spinner />
              )
            ) : data.disabled ? (
              s.disabled
            ) : (
              <Button size="sm" onClick={() => show(true)}>
                {s.add}
              </Button>
            )}
          </span>
        </div>
        {data?.grants.map((g) => (
          <div className="sr" key={g.id}>
            <div className="oc-connect-name">
              <bdi>{g.name}</bdi> ·{" "}
              {g.expiresAt <= Date.now()
                ? s.expired
                : g.permission === "operate"
                  ? s.operate
                  : g.permission
                    ? s.read
                    : g.client
                      ? s.wait
                      : s.new}
              <small>
                {g.permission && `${g.projectDir ?? s.all} · `}
                {s.until(new Date(g.expiresAt).toLocaleString())}
              </small>
              {!!g.activity.length && (
                <details>
                  <summary>{s.history}</summary>
                  {g.activity.map((item) => (
                    <small key={`${item.at}-${item.name}-${item.taskId}`}>
                      {new Date(item.at).toLocaleString()} · {s.actions[item.name] ?? item.name}{" "}
                      {item.taskId}
                    </small>
                  ))}
                </details>
              )}
            </div>
            <span className="v">
              {g.permission && !data.disabled && (
                <Button size="sm" disabled={busy} onClick={() => edit(g)}>
                  {s.change}
                </Button>
              )}
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void run(() => outside.revoke({ id: g.id }))}
              >
                {s.revoke}
              </Button>
            </span>
          </div>
        ))}
      </div>
      {editing && <Consent key={editing.id} app={editing} close={() => edit(undefined)} />}
      {open && (
        <Dialog
          busy={busy}
          title={s.title}
          confirm={config ? s.copy : s.create}
          disabled={!name.trim()}
          onClose={close}
          onConfirm={() =>
            void run(async () => {
              if (!config) {
                setConfig((await outside.invite({ name })).config);
                return;
              }
              await navigator.clipboard.writeText(config);
              toast(s.copied);
              close();
            })
          }
        >
          {config ? (
            <>
              <p>{s.private}</p>
              <textarea
                aria-label={s.config}
                readOnly
                rows={6}
                className="fld"
                value={config}
                onFocus={(e) => e.target.select()}
              />
            </>
          ) : (
            <label className="fg">
              <span>{s.name}</span>
              <input
                className="fld"
                value={name}
                maxLength={90}
                placeholder={s.hint}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
          )}
        </Dialog>
      )}
    </>
  );
}
