import {
  type AppClient,
  REMOTE_PORT,
  type RemotePlan,
  type RemoteRoute,
} from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Segmented, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { useRead } from "../useAction.ts";
import { errors, routes, w } from "./text.ts";

export interface Dialog {
  busy: boolean;
  problem?: string;
  close: () => void;
  run: (work: () => Promise<void>) => void;
}
export function Setup({ busy, problem, close, run }: Dialog) {
  const { remote } = useClient();
  const [mode, setMode] = useState<RemoteRoute["mode"]>("lan");
  const [port, setPort] = useState(String(REMOTE_PORT));
  const [address, setAddress] = useState("");
  const [domain, setDomain] = useState("");
  const [plan, setPlan] = useState<RemotePlan>();
  const [submitted, setSubmitted] = useState<RemoteRoute["mode"]>();
  const { result, retry } = useRead(
    useCallback(() => remote.interfaces({}), [remote]),
    mode === "lan",
  );
  const choices = result?.filter((i) => i.private) ?? [];
  const selected = choices.find((i) => i.address === address) ?? choices[0];
  const options = choices.map((i) => ({ value: i.address, label: `${i.name} · ${i.address}` }));
  const valid = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  function change(next: RemoteRoute["mode"]) {
    if (busy) return;
    setMode(next);
    setPlan(undefined);
    setSubmitted(undefined);
  }
  async function enable(id: string) {
    try {
      await remote.enable({ planId: id });
      close();
    } catch (e) {
      setPlan(undefined);
      throw e;
    }
  }
  async function preview() {
    setSubmitted(mode);
    const input: Parameters<AppClient["remote"]["plan"]>[0] = { mode, port: Number(port) };
    if (mode === "lan") {
      input.address = selected?.address;
      input.domain = domain.trim();
    }
    const next = await remote.plan(input);
    if (mode === "tailscale" || next.blocked) setPlan(next);
    else await enable(next.planId);
  }
  return (
    <Sheet
      label={w.setup}
      width={490}
      className="remote-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{plan ? w.confirmServe : w.setup}</h3>
      {plan ? (
        <div className="remote-form">
          <p>{plan.origin}</p>
          <span>
            {w.existing} · {plan.existing.join("、") || w.noExisting}
          </span>
          <div>
            {w.command}
            <div className="path m">{plan.commands.join("\n")}</div>
          </div>
          <p>{w.serveHint}</p>
          {plan.blocked && <p role="alert">{errors[plan.blocked] ?? w.failed}</p>}
        </div>
      ) : (
        <div className="remote-form">
          <Segmented
            wide
            label={w.setup}
            value={mode}
            options={Object.entries(routes).map(([value, label]) => ({
              value: value as RemoteRoute["mode"],
              label,
            }))}
            onChange={change}
          />
          {mode === "lan" && (
            <>
              <div className="remote-field">
                <span>{w.card}</span>
                {result === undefined ? (
                  <Spinner />
                ) : result === null ? (
                  <Button size="sm" onClick={() => void retry()}>
                    {w.retry}
                  </Button>
                ) : selected ? (
                  <Select
                    label={w.network}
                    value={options.find((o) => o.value === selected.address)?.label ?? ""}
                    options={options}
                    onChange={setAddress}
                  />
                ) : (
                  <span className="k2">{w.off}</span>
                )}
              </div>
              {selected && (
                <label className="remote-field">
                  {w.domain}
                  <input
                    value={domain}
                    placeholder={w.domainHint}
                    onChange={(e) => setDomain(e.currentTarget.value)}
                  />
                </label>
              )}
              <p>
                {result === null
                  ? w.readFailed
                  : result && !selected
                    ? w.noNetworks
                    : w.privateOnly}
              </p>
            </>
          )}
          {mode === "tailscale" && (
            <div>
              <b>{w.tailscale}</b>
              <p>{w.tailHint}</p>
            </div>
          )}
          {mode === "local" && <p>{w.localBody}</p>}
          <label className="remote-field">
            {w.port}
            <input
              inputMode="numeric"
              value={port}
              maxLength={5}
              onChange={(e) => setPort(e.currentTarget.value)}
            />
          </label>
          {!valid && <p role="alert">{errors.port_invalid}</p>}
        </div>
      )}
      {submitted === mode && problem && <p role="alert">{problem}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={plan ? () => setPlan(undefined) : close}>
          {plan ? w.back : w.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={
            busy || !!plan?.blocked || !valid || (mode === "lan" && (!selected || !domain.trim()))
          }
          onClick={() => run(() => (plan ? enable(plan.planId) : preview()))}
        >
          {busy && <Spinner />}
          {mode === "tailscale" && !plan ? w.preview : w.open}
        </Button>
      </div>
    </Sheet>
  );
}
