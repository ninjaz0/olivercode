import type {
  BackgroundAction,
  BackgroundPlan,
  LocalDiagnostics,
  ManagedPolicy,
} from "@olivercode/contracts";
import { useCallback, useEffect, useState } from "react";
import { agentName } from "../../../../app/agents.ts";
import { useClient } from "../../../../app/client.tsx";
import { Button, Empty, Icon, IconButton, Segmented, Spinner } from "../../../../kit/basic.tsx";
import { Sheet } from "../../../../kit/overlay.tsx";
import { Select } from "../../Controls.tsx";
import { bytes } from "../../catalog.ts";
import { useRead } from "../../useAction.ts";
import {
  actions,
  agentFields,
  features,
  levels,
  names,
  operations,
  preferences,
  serviceNames,
  words as w,
} from "./text.ts";
import "./local.css";

type Panel = keyof typeof names;
export function LocalSheet({
  kind,
  close,
  open,
}: {
  kind: Panel;
  close: () => void;
  open: (kind: "tasks" | "repair") => void;
}) {
  return (
    <Sheet
      width={kind === "diagnostics" ? 640 : 520}
      className="health-sheet local-sheet"
      label={names[kind]}
      onClose={close}
    >
      <div className="f">
        <h3>{names[kind]}</h3>
        <span className="sp" />
        <IconButton label={w.close} icon="x" onClick={close} />
      </div>
      {kind === "service" ? (
        <Service />
      ) : kind === "policy" ? (
        <Policy />
      ) : (
        <Diagnostics open={open} />
      )}
    </Sheet>
  );
}
function Missing({ retry }: { retry: () => void }) {
  return (
    <Empty>
      <span role="alert">{w.missing}</span>
      <Button onClick={retry}>{w.retry}</Button>
    </Empty>
  );
}

function Service() {
  const { local } = useClient();
  const { result: s, retry } = useRead(useCallback(() => local.status({}), [local]));
  const [plan, setPlan] = useState<BackgroundPlan>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  async function act(action?: BackgroundAction) {
    if (busy) return;
    fail(false);
    setBusy(true);
    try {
      if (action) setPlan(await local.plan({ action }));
      else if (plan) {
        await local.apply({ planId: plan.planId });
        setPlan(undefined);
        await retry();
      }
    } catch {
      fail(true);
      setPlan(undefined);
      await retry();
    } finally {
      setBusy(false);
    }
  }
  if (s === null) return <Missing retry={retry} />;
  if (!s) return <Spinner />;
  const choices: BackgroundAction[] = s.installed
    ? [...(s.running ? ["stop" as const] : []), "restart", "repair", "remove", "uninstall"]
    : ["install"];
  return (
    <>
      <div className="health-budget">
        <div>
          <strong>
            {s.running ? w.attached : s.paused ? w.paused : s.installed ? w.installed : w.inactive}
          </strong>
          <div className="k2 t12">
            {s.available
              ? s.running
                ? w.running
                : s.paused
                  ? w.pausedHelp
                  : w.off
              : w.unavailable}
          </div>
        </div>
        {s.available &&
          !plan &&
          !busy &&
          (s.installed ? (
            <Select
              label={names.service}
              value={w.more}
              options={choices.map((value) => ({ value, label: actions[value] }))}
              onChange={(action) => void act(action)}
            />
          ) : (
            <Button kind="primary" size="sm" onClick={() => void act("install")}>
              {actions.install}
            </Button>
          ))}
        {busy && <Spinner />}
      </div>
      {error && <p role="alert">{w.changed}</p>}
      {plan ? (
        <>
          <h4>{actions[plan.action]}</h4>
          <ol>
            {plan.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="bs">
            <Button disabled={busy} onClick={() => setPlan(undefined)}>
              {w.cancel}
            </Button>
            <Button
              kind={["remove", "uninstall", "stop"].includes(plan.action) ? "danger" : "primary"}
              disabled={busy}
              onClick={() => void act()}
            >
              {actions[plan.action]}
            </Button>
          </div>
        </>
      ) : (
        <div className="gp">
          <Pair label={w.version} value={s.version} />
          <Pair label={w.user} value={s.name} />
          <Pair label={w.where} value={s.location} />
        </div>
      )}
    </>
  );
}
function Pair({ label, value }: { label: string; value: string }) {
  return (
    <div className="sr">
      <span>{label}</span>
      <span className="v">{value}</span>
    </div>
  );
}
function Rules({ p }: { p: ManagedPolicy }) {
  const rows: [string, string][] = [];
  if (p.agents) rows.push([w.agents, p.agents.map(agentName).join("、") || w.none]);
  if (p.permissionCeiling) rows.push([w.limit, levels[p.permissionCeiling]]);
  if (p.disabled?.length) rows.push([w.disabled, p.disabled.map((f) => features[f]).join("、")]);
  if (p.clients) rows.push([w.clients, p.clients.map((k) => preferences[k]).join("、") || w.none]);
  if (p.lockedAgents?.length) rows.push([w.lockedAgents, p.lockedAgents.map(agentName).join("、")]);
  for (const [id, fields] of Object.entries(p.lockedAgentFields ?? {}))
    rows.push([
      `${agentName(id)} · ${w.locked}`,
      fields.map((field) => agentFields[field]).join("、"),
    ]);
  for (const [label, fields] of [
    [w.locked, p.locked],
    [w.defaults, p.defaults],
  ] as const) {
    for (const [key, value] of Object.entries(fields ?? {}))
      rows.push([`${preferences[key]} · ${label}`, preferences[value] ?? value]);
  }
  if (p.expiresAt) rows.push([w.expiry, new Date(p.expiresAt).toLocaleString()]);
  return (
    <>
      <div className="health-budget">
        <strong className="f">
          <Icon name="lock" />
          {w.managed}
        </strong>
        <span className="k2 t12">
          {w.revision} {p.revision}
        </span>
      </div>
      <div className="gp">
        {rows.map(([label, value]) => (
          <Pair key={label} label={label} value={value} />
        ))}
        <Pair label={w.help} value={p.support ?? w.admin} />
      </div>
    </>
  );
}
function Policy() {
  const { local } = useClient();
  const { result, retry } = useRead(useCallback(() => local.policy({}), [local]));
  if (result === null) return <Missing retry={retry} />;
  if (!result) return <Spinner />;
  return (
    <>
      {result.policy ? <Rules p={result.policy} /> : <p>{w.empty}</p>}
      <h4>{w.source}</h4>
      <div className="m k2 t12">{result.path}</div>
    </>
  );
}
function Chart({
  label,
  format,
  values,
}: {
  label: string;
  values: number[];
  format: (x: number) => string;
}) {
  const max = Math.max(1, ...values);
  const points = values
    .map((v, i) => `${(i * 240) / Math.max(1, values.length - 1)},${40 - (v / max) * 36}`)
    .join(" ");
  const value = values.at(-1);
  return (
    <div className="local-chart" title={w.history}>
      <div className="f">
        <span>{label}</span>
        <span className="sp" />
        <strong>{value === undefined ? "—" : format(value)}</strong>
      </div>
      <svg viewBox="0 0 240 44" preserveAspectRatio="none" aria-hidden="true">
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
type Tab = "records" | "failures" | "slow";
function Diagnostics({ open }: { open: (kind: "tasks" | "repair") => void }) {
  const { local } = useClient();
  const [tab, choose] = useState<Tab>("records");
  const [data, set] = useState<LocalDiagnostics | null>();
  const [seq, retry] = useState(0);
  useEffect(() => {
    if (seq > 0) set(undefined);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const current = await local.diagnostics({});
        if (active) {
          set(current);
          timer = setTimeout(refresh, 2000);
        }
      } catch {
        if (active) set(null);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [local, seq]);
  if (data === null)
    return (
      <Missing
        retry={() => {
          set(undefined);
          retry((n) => n + 1);
        }}
      />
    );
  if (!data) return <Spinner />;
  const rows = data[tab];
  return (
    <>
      <div className="local-charts">
        <Chart
          label={w.processor}
          values={data.samples.map((v) => v.cpu)}
          format={(n) => `${n}%`}
        />
        <Chart label={w.memory} values={data.samples.map((v) => v.memory)} format={bytes} />
      </div>
      <Segmented<Tab>
        label={w.trace}
        value={tab}
        wide
        onChange={choose}
        options={[
          { value: "records", label: w.live },
          { value: "failures", label: w.failures },
          { value: "slow", label: w.slow },
        ]}
      />
      <section className="local-stream" aria-label={w.trace}>
        {rows.length ? (
          rows.map((row) => {
            const op =
              operations[row.operation] ??
              serviceNames[row.operation.split(".")[0] ?? ""] ??
              w.trace;
            return (
              <div
                className="local-record"
                key={"seq" in row ? row.seq : row.operation}
                title={row.operation}
              >
                {"count" in row ? (
                  <>
                    <span>{op}</span>
                    <span>{w.count(row.count)}</span>
                    <span>
                      {w.avg} {w.elapsed(row.average)}
                    </span>
                    <span>
                      {w.max} {w.elapsed(row.maximum)}
                    </span>
                  </>
                ) : (
                  <>
                    <time>{new Date(row.at).toLocaleTimeString("zh-CN", { hour12: false })}</time>
                    <span>{op}</span>
                    {row.error ? (
                      <span className="am">
                        {w.failed} ·{" "}
                        {row.error === "untrusted_project"
                          ? w.blocked
                          : row.error === "engine_unavailable"
                            ? w.connection
                            : w.retryTask}
                      </span>
                    ) : (
                      <span />
                    )}
                    <span>{w.elapsed(row.elapsed)}</span>
                  </>
                )}
              </div>
            );
          })
        ) : (
          <Empty>
            {tab === "records" ? w.noRecords : tab === "failures" ? w.noFailures : w.noSlow}
          </Empty>
        )}
      </section>
      <div className="bs">
        <Button onClick={() => open("repair")}>{w.check}</Button>
        <Button onClick={() => open("tasks")}>{w.processes}</Button>
      </div>
    </>
  );
}
