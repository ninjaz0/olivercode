import type { Flow, FlowPending, FlowSummary, FlowValues } from "@olivercode/contracts";
import { Fragment, useState } from "react";
import { Dialog } from "../../../app/Dialog.tsx";
import { folderName } from "../../../app/list.ts";
import { go, type Route } from "../../../app/route.ts";
import { Button, Empty, Icon, IconButton, Toggle } from "../../../kit/basic.tsx";
import { when } from "../model.ts";
import { AutoTabs, Field, Loading } from "./Common.tsx";
import { FlowEditor } from "./Editor.tsx";
import { History, RunPanel, Status } from "./History.tsx";
import { HookPanel } from "./Hook.tsx";
import { clock, loadFlows, referenced, stamp, useChange, useFlows } from "./model.ts";
import { explain, states, triggers, w } from "./text.ts";
import { usePending } from "./Waiting.tsx";
import "./style.css";

type Panel =
  | { type: "edit"; flow?: Flow; step?: string }
  | { type: "history" | "hook" | "start" | "signal"; flow: Flow }
  | { type: "run"; id: string; step?: string };
function Card({
  flow,
  summary,
  items,
  show,
}: {
  flow: Flow;
  summary?: FlowSummary;
  items: FlowPending[];
  show: (p: Panel) => void;
}) {
  const { busy, change } = useChange();
  const { flowId, definition, revision } = flow;
  const { trigger } = definition;
  const waiting = items.find((item) => item.runId === summary?.runId);
  const active = summary && summary.endedAt === undefined;
  const sameVersion = summary?.revision === revision;
  const caption =
    trigger.kind === "schedule" ? when(trigger.cadence, Date.now(), clock) : triggers[trigger.kind];
  const canStart = trigger.kind !== "hook";
  function start() {
    if (referenced(definition.steps).length) return show({ type: "start", flow });
    void change(async (api) => {
      const result = await api.start({ flowId, revision, requestId: crypto.randomUUID() });
      show({ type: "run", id: result.runId });
    });
  }
  return (
    <article className={`gp fl-card${waiting ? " fl-waiting" : ""}`}>
      <div className="fl-line fl-head">
        {summary ? <Status state={summary.state} /> : <Icon name="flow" size="s" />}
        <button
          type="button"
          className="b el"
          title={definition.title}
          onClick={() => show({ type: "edit", flow })}
        >
          {definition.title}
        </button>
        <span className="k2 t12 el">
          {caption} · {summary?.subject ?? folderName(flow.projectDir)}
        </span>
        <span className="sp" />
        {summary && (
          <button
            type="button"
            className="k2 n t12 el"
            onClick={() => show({ type: "run", id: summary.runId })}
          >
            {states[summary.state]} · {stamp(summary.startedAt)}
          </button>
        )}
        {active ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void change((api) => api.stop({ runId: summary.runId }))}
          >
            {w.stop}
          </Button>
        ) : (
          canStart &&
          flow.enabled && (
            <Button size="sm" disabled={busy} onClick={start}>
              {w.start}
            </Button>
          )
        )}
        {trigger.kind === "hook" && (
          <Button size="sm" onClick={() => show({ type: "hook", flow })}>
            {w.address}
          </Button>
        )}
        {definition.steps.some(
          (s) =>
            s.kind === "signal" ||
            (s.kind === "parallel" && s.actions.some((a) => a.kind === "signal")),
        ) && (
          <Button size="sm" onClick={() => show({ type: "signal", flow })}>
            {w.signal}
          </Button>
        )}
        <IconButton
          size="sm"
          icon="clock"
          label={w.history}
          onClick={() => show({ type: "history", flow })}
        />
        <IconButton
          size="sm"
          icon="pen"
          label={w.edit}
          onClick={() => show({ type: "edit", flow })}
        />
        <Toggle
          label={`${w.enable} · ${definition.title}`}
          checked={flow.enabled}
          onChange={(enabled) =>
            void change((api) =>
              api.save({ flowId, revision, definition, projectDir: flow.projectDir, enabled }),
            )
          }
        />
      </div>
      <div className="fsteps">
        {definition.steps.map((step, i) => {
          const current = sameVersion && active && step.id === summary.current;
          const state = sameVersion ? summary?.progress?.[step.id] : undefined;
          const done = state === "done";
          return (
            <Fragment key={step.id}>
              {i > 0 && <i />}
              <button
                type="button"
                className={current ? (waiting ? "w" : "r") : done ? "k" : ""}
                onClick={() =>
                  summary && state
                    ? show({ type: "run", id: summary.runId, step: step.id })
                    : show({ type: "edit", flow, step: step.id })
                }
              >
                {current ? (
                  <Status state={summary.state} />
                ) : state ? (
                  <Status state={state} />
                ) : (
                  <span className="n t12">{i + 1}</span>
                )}
                <span className="el">{step.title}</span>
              </button>
            </Fragment>
          );
        })}
      </div>
      {flow.problem && <div className="fl-foot rd">{explain(flow.problem)}</div>}
      {waiting && (
        <div className="fl-line fl-foot">
          <span className="el">{waiting.label}</span>
          <span className="sp" />
          <Button
            size="sm"
            kind="primary"
            onClick={() => show({ type: "run", id: waiting.runId, step: waiting.stepId })}
          >
            {w.view}
          </Button>
        </div>
      )}
      {summary?.state === "failed" && (
        <div className="fl-line fl-foot">
          <span className="rd el">{explain(summary.reason)}</span>
          <span className="sp" />
          <Button size="sm" onClick={() => show({ type: "run", id: summary.runId })}>
            {w.read}
          </Button>
        </div>
      )}
    </article>
  );
}
function Inputs({
  flow,
  signal,
  close,
  open,
}: {
  flow: Flow;
  signal: boolean;
  close: () => void;
  open: (id: string) => void;
}) {
  const { busy, change } = useChange();
  const [values, set] = useState<FlowValues>({});
  const [broadcast, toggle] = useState(false);
  const fields = signal ? [w.channel, w.signalText] : referenced(flow.definition.steps);
  const send = () =>
    void change(async (api) => {
      if (signal) {
        await api.signal({
          flowId: flow.flowId,
          channel: String(values[w.channel]),
          value: String(values[w.signalText]),
          broadcast,
        });
        close();
      } else
        open(
          (
            await api.start({
              flowId: flow.flowId,
              revision: flow.revision,
              requestId: crypto.randomUUID(),
              input: Object.fromEntries(
                Object.entries(values).map(([key, value]) => [
                  key,
                  key === "number" && /^\d+$/.test(String(value)) ? Number(value) : value,
                ]),
              ),
            })
          ).runId,
        );
    });
  return (
    <Dialog
      title={signal ? w.signal : w.manualInput}
      busy={busy}
      disabled={fields.some((f) => !values[f])}
      confirm={signal ? w.send : w.runNow}
      onClose={close}
      onConfirm={send}
    >
      <div className="fl-fields">
        {fields.map((key) => (
          <Field key={key} label={key}>
            <input
              className="fld"
              value={String(values[key] ?? "")}
              onChange={(e) => set({ ...values, [key]: e.target.value })}
            />
          </Field>
        ))}
        {signal && (
          <label className="fl-check">
            <input type="checkbox" checked={broadcast} onChange={(e) => toggle(e.target.checked)} />
            {w.broadcast}
          </label>
        )}
      </div>
    </Dialog>
  );
}
export function FlowPage({ route }: { route: Extract<Route, { page: "auto" }> }) {
  const { data, retry, error } = useFlows(loadFlows);
  const items = usePending();
  const [panel, show] = useState<Panel>();
  const selected: Panel | undefined =
    panel ??
    (route.runId
      ? { type: "run", id: route.runId, step: route.stepId }
      : route.hook && data?.flows.find((f) => f.definition.trigger.kind === "hook")
        ? {
            type: "hook",
            flow: data.flows.find((f) => f.definition.trigger.kind === "hook") as Flow,
          }
        : undefined);
  function close() {
    show(undefined);
    if (route.runId || route.hook) go({ page: "auto", flows: true });
  }
  const open = (id: string) => show({ type: "run", id });
  return (
    <main className="mid pn auto-page">
      <div className="ph">
        <AutoTabs flows />
        <span className="sp" />
        <IconButton
          label={w.settings}
          icon="gear"
          size="sm"
          onClick={() => go({ page: "settings", section: "threads" })}
        />
        <Button
          kind="primary"
          size="sm"
          disabled={!data || error}
          onClick={() => show({ type: "edit" })}
        >
          <Icon name="plus" size="xs" />
          {w.create}
        </Button>
      </div>
      <div className="pb">
        {error || !data ? (
          <Loading error={error} retry={retry} />
        ) : (
          <>
            {!data.preferences.enabled && (
              <div className="fl-line fl-label">
                <span>{w.disabled}</span>
                <Button onClick={() => go({ page: "settings", section: "threads" })}>
                  {w.openSettings}
                </Button>
              </div>
            )}
            {!data.flows.length && <Empty>{w.empty}</Empty>}
            {data.flows.map((flow) => (
              <Card
                key={flow.flowId}
                flow={flow}
                summary={data.recent.find((r) => r.flowId === flow.flowId)}
                items={items}
                show={show}
              />
            ))}
          </>
        )}
      </div>
      {data && selected?.type === "edit" && (
        <FlowEditor
          flow={selected.flow}
          initial={selected.step}
          flows={data.flows}
          close={close}
          hook={(flow) => show({ type: "hook", flow })}
        />
      )}
      {selected?.type === "history" && <History flow={selected.flow} open={open} close={close} />}
      {data && selected?.type === "run" && (
        <RunPanel
          key={selected.id}
          runId={selected.id}
          initial={selected.step}
          open={open}
          flows={data.flows}
          close={close}
          back={(flow) => show({ type: "history", flow })}
        />
      )}
      {selected?.type === "hook" && <HookPanel flow={selected.flow} close={close} open={open} />}
      {(selected?.type === "start" || selected?.type === "signal") && (
        <Inputs
          flow={selected.flow}
          signal={selected.type === "signal"}
          open={open}
          close={close}
        />
      )}
    </main>
  );
}
