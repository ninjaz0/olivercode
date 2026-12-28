import {
  type AppClient,
  REMOTE_PORT,
  type RemotePlan,
  type RemoteRoute,
} from "@olivercode/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Segmented, Spinner, Toggle } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { useRead } from "../useAction.ts";
import { errors, routes, w } from "./text.ts";

export interface Dialog {
  busy: boolean;
  problem?: string;
  close: () => void;
  run: (work: () => Promise<void>) => void;
}
type Props = Dialog & { noTunnel?: boolean; quick: boolean; showCode: () => Promise<void> };

function TailHelp({ missing }: { missing: boolean }) {
  const { shell } = useClient();
  const toast = useToast();
  const url = "https://tailscale.com/download";
  return (
    <details className="remote-more" key={String(missing)} open={missing}>
      <summary>{w.installHelp}</summary>
      <ol>
        <li>{w.tailStep1}</li>
        <li>{w.tailStep2}</li>
        <li>{w.tailStep3}</li>
      </ol>
      <button
        type="button"
        className="bl"
        onClick={() => void shell.openUrl({ url }).catch(() => toast(w.openFailed))}
      >
        {w.download}
      </button>
    </details>
  );
}

export function Setup({ busy, problem, close, run, quick, showCode, noTunnel }: Props) {
  const { remote } = useClient();
  const [mode, setMode] = useState<RemoteRoute["mode"]>("lan");
  const [port, setPort] = useState(String(REMOTE_PORT));
  const [address, setAddress] = useState("");
  const [domain, setDomain] = useState("");
  const [https, setHttps] = useState(false);
  const [plan, setPlan] = useState<RemotePlan>();
  const [submitted, setSubmitted] = useState<RemoteRoute["mode"]>();
  const automatic = useRef(quick);
  const { result, retry } = useRead(
    useCallback(() => remote.interfaces({}), [remote]),
    mode === "lan",
  );
  const choices = result?.filter((i) => i.networkId) ?? [];
  const selected = choices.find((i) => i.address === address) ?? choices[0];
  const options = choices.map((i) => ({ value: i.address, label: `${i.name} · ${i.address}` }));
  const valid = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  const error = submitted === mode ? problem : undefined;
  const needsTrust = mode === "lan" && selected && !selected.trusted;
  function change(next: RemoteRoute["mode"]) {
    if (busy) return;
    automatic.current = false;
    setMode(next);
    setPlan(undefined);
    setSubmitted(undefined);
  }
  async function enable(planId: string, confirmation?: RemotePlan["confirmation"]) {
    try {
      await remote.enable({ planId, confirmation });
      if (quick && mode !== "local") await showCode();
      else close();
    } catch (e) {
      setPlan(undefined);
      throw e;
    }
  }
  async function preview() {
    setSubmitted(mode);
    const input: Parameters<AppClient["remote"]["plan"]>[0] = { mode, port: Number(port) };
    if (mode === "lan") {
      if (!selected?.networkId) return;
      input.address = selected.address;
      input.networkId = selected.networkId;
      if (https) input.domain = domain.trim();
    }
    const next = await remote.plan(input);
    if (mode === "tailscale" || next.blocked) {
      setPlan(next);
      return;
    }
    const consent = needsTrust ? (selected.public ? "public" : "home") : undefined;
    if (next.confirmation !== consent) {
      await retry();
      return;
    }
    await enable(next.planId, consent);
  }
  const start = useEffectEvent(() => run(preview));
  useEffect(() => {
    if (!automatic.current || mode !== "lan" || result === undefined) return;
    automatic.current = false;
    if (choices.length === 1 && selected?.trusted && !busy) start();
  }, [mode, result, choices.length, selected?.trusted, busy]);

  const action =
    mode === "tailscale" && !plan
      ? w.preview
      : needsTrust && selected.public
        ? w.confirmPublic
        : quick && mode === "lan"
          ? w.pairHome
          : needsTrust
            ? w.confirmHome
            : w.open;
  const portField = (
    <label className="remote-field">
      {w.port}
      <input
        className="fld"
        inputMode="numeric"
        value={port}
        maxLength={5}
        onChange={(e) => setPort(e.currentTarget.value)}
      />
    </label>
  );
  return (
    <Sheet
      label={w.setup}
      width={490}
      className="remote-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{plan ? w.confirmServe : quick ? w.pair : w.setup}</h3>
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
            // Trying it on this computer alone is for developers. It waits under "more".
            options={Object.entries(routes)
              .filter(([value]) => !noTunnel || value !== "tailscale")
              .filter(
                ([value]) => value !== "local" || mode === "local" || (result && !choices.length),
              )
              .map(([value, label]) => ({ value: value as RemoteRoute["mode"], label }))}
            onChange={change}
          />
          {mode === "lan" && (
            <>
              <div className="remote-field">
                <span>{w.card}</span>
                {result === undefined ? (
                  <Spinner />
                ) : selected ? (
                  <Select
                    label={w.network}
                    value={options.find((o) => o.value === selected.address)?.label ?? ""}
                    options={options}
                    onChange={setAddress}
                  />
                ) : (
                  <Button size="sm" onClick={() => void retry()}>
                    {w.retry}
                  </Button>
                )}
              </div>
              {result !== undefined && !selected && (
                <p>{result === null ? w.readFailed : w.noNetworks}</p>
              )}
              {selected && (
                <>
                  {selected.trusted && <span className="k2">{w.remembered}</span>}
                  <p>{https ? w.ownHint : w.homeWarning}</p>
                  {needsTrust && selected.public && <p role="alert">{w.publicWarning}</p>}
                  <details className="remote-more">
                    <summary>{w.advanced}</summary>
                    <div className="remote-form">
                      {portField}
                      <div className="remote-field">
                        <span>{w.ownDomain}</span>
                        <Toggle label={w.ownDomain} checked={https} onChange={setHttps} />
                      </div>
                      {https && (
                        <label className="remote-field">
                          {w.domain}
                          <input
                            className="fld"
                            value={domain}
                            placeholder={w.domainHint}
                            onChange={(e) => setDomain(e.currentTarget.value)}
                          />
                        </label>
                      )}
                      <button type="button" className="bl" onClick={() => change("local")}>
                        {routes.local}
                      </button>
                    </div>
                  </details>
                </>
              )}
            </>
          )}
          {mode === "tailscale" && (
            <>
              <p>{w.tailHint}</p>
              <TailHelp missing={!!error && error === errors.tailscale_missing} />
            </>
          )}
          {mode === "local" && <p>{w.localBody}</p>}
          {mode !== "lan" && portField}
          {!valid && <p role="alert">{errors.port_invalid}</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={plan ? () => setPlan(undefined) : close}>
          {plan ? w.back : w.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={
            busy ||
            !!plan?.blocked ||
            !valid ||
            (mode === "lan" && (!selected || (https && !domain.trim())))
          }
          onClick={() => run(() => (plan ? enable(plan.planId) : preview()))}
        >
          {busy && <Spinner />}
          {action}
        </Button>
      </div>
    </Sheet>
  );
}
