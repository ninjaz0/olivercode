import {
  type Flow,
  type FlowAction,
  type FlowReceipt,
  type FlowRun,
  type FlowStep,
  type FlowSummary,
  flowStep,
} from "@olivercode/contracts";
import { useCallback, useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Dialog } from "../../../app/Dialog.tsx";
import { go } from "../../../app/route.ts";
import { Button, Done, Empty, Failed, IconButton, Spinner, Waiting } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { options } from "../../tools/common.tsx";
import { Loading, Menu } from "./Common.tsx";
import { type API, details, stamp, useChange, useFlows, words } from "./model.ts";
import { explain, fieldName, progress, states, types, w } from "./text.ts";

export function Status({ state }: { state: FlowSummary["state"] | FlowReceipt["state"] }) {
  if (state === "done") return <Done />;
  if (state === "failed" || state === "stopped") return <Failed />;
  if (state === "running" || state === "sent") return <Spinner />;
  return <Waiting />;
}
export function History({
  flow,
  open,
  close,
}: {
  flow: Flow;
  open: (id: string) => void;
  close: () => void;
}) {
  const { data, error, retry } = useFlows(
    useCallback((api: API) => api.history({ flowId: flow.flowId }), [flow.flowId]),
  );
  const [query, search] = useState(""),
    [filter, set] = useState<string>("");
  const rows = data?.runs.filter(
    (r) =>
      (filter ? r.state === filter : r.state !== "skipped") &&
      [r.title, r.subject, ...r.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Sheet className="fl-sheet" width={620} label={w.history} onClose={close}>
      <div className="fl-line">
        <h3>{w.history}</h3>
        <span className="sp" />
        <IconButton label={w.close} icon="x" onClick={close} />
      </div>
      <div className="fl-line fl-label">
        <input
          className="fld sm sp"
          aria-label={w.search}
          placeholder={w.search}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Menu
          label={w.allStates}
          value={filter}
          items={[{ value: "", label: w.allStates }, ...options(states)]}
          onChange={set}
        />
      </div>
      {error || !rows ? (
        <Loading error={error} retry={retry} />
      ) : !rows.length ? (
        <Empty>{w.noRuns}</Empty>
      ) : (
        <div className="gp">
          {rows.map((r) => (
            <button type="button" className="sr" key={r.runId} onClick={() => open(r.runId)}>
              <Status state={r.state} />
              <b className="el">{r.title}</b>
              <span className="el k2">
                {r.subject} {r.tags.join(" · ")}
              </span>
              <span className="v n t12">
                {stamp(r.startedAt)} · {w.version(r.revision)}
              </span>
              <span>{states[r.state]}</span>
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}
function Answer({ run, r, step }: { run: FlowRun; r: FlowReceipt; step: FlowAction | FlowStep }) {
  const { busy, change } = useChange(),
    { shell } = useClient();
  const [choice, set] = useState<string>(),
    [answer, write] = useState("");
  const unknown = r.state === "unknown";
  const ask = step.kind === "ask" ? step : undefined;
  const send = (action: "continue" | "retry" | "done" | "stop") =>
    void change((api) =>
      api.answer({
        runId: run.runId,
        token: r.token,
        action,
        choice,
        answer,
        command:
          action === "continue" && step.kind === "command"
            ? { projectDir: run.flow.projectDir, command: step.command }
            : undefined,
      }),
    );
  return (
    <div className="fl-fields fl-answer">
      {unknown ? (
        <>
          <b>{w.unknown}</b>
          {step.kind === "command" && <pre dir="ltr">{step.command}</pre>}
          {step.kind === "ai" && (
            <>
              {step.output && (
                <span>
                  {w.restoreFields} {Object.keys(step.output).join("、")}
                </span>
              )}
              <textarea
                className="fld"
                rows={3}
                value={answer}
                aria-label={w.reply}
                placeholder={w.restore}
                onChange={(e) => write(e.target.value)}
              />
            </>
          )}
        </>
      ) : step.kind === "command" ? (
        <>
          <b>{w.command}</b>
          <span className="m k2">{run.flow.projectDir}</span>
          <pre dir="ltr">{step.command}</pre>
        </>
      ) : (
        ask && (
          <>
            <b>{ask.question}</b>
            {ask.link && (
              <Button
                size="sm"
                onClick={() => void change(() => shell.openUrl({ url: ask.link ?? "" }))}
              >
                {w.link}
              </Button>
            )}
            {ask.choices?.map((c) => (
              <label key={c.label} className="fl-check">
                <input
                  type="radio"
                  name={r.token}
                  checked={choice === c.label}
                  onChange={() => set(c.label)}
                />
                {c.label}
                <span className="k2">{c.description}</span>
              </label>
            ))}
            <textarea
              className="fld"
              rows={2}
              aria-label={w.reply}
              placeholder={ask.requireAnswer ? w.reason : w.optional}
              value={answer}
              onChange={(e) => write(e.target.value)}
            />
          </>
        )
      )}
      <div className="fl-line">
        {r.deadline && <span className="k2 n t12">{stamp(r.deadline)}</span>}
        <span className="sp" />
        <Button disabled={busy} onClick={() => send("stop")}>
          {w.stop}
        </Button>
        {unknown ? (
          <>
            <Button disabled={busy} onClick={() => send("retry")}>
              {w.redo}
            </Button>
            <Button
              kind="primary"
              disabled={busy || (step.kind === "ai" && !!step.output && !answer.trim())}
              onClick={() => send("done")}
            >
              {w.resolved}
            </Button>
          </>
        ) : (
          <Button
            kind="primary"
            disabled={
              busy || !!(ask?.choices && !choice) || !!(ask?.requireAnswer && !answer.trim())
            }
            onClick={() => send("continue")}
          >
            {step.kind === "command" ? w.allow : w.resume}
          </Button>
        )}
      </div>
    </div>
  );
}
function Result({
  run,
  r,
  step,
  open,
  retry,
}: {
  run: FlowRun;
  r: FlowReceipt;
  step: FlowStep | FlowAction;
  open: (id: string) => void;
  retry: () => void;
}) {
  const data = details(run, step, r);
  const pending = r.state === "ask" || r.state === "unknown";
  const valid =
    (run.flow.definition.steps.some((s) => s.id === r.stepId) ||
      run.flow.definition.cleanup?.id === r.stepId) &&
    run.endedAt !== undefined &&
    run.state !== "skipped";
  const { busy, change } = useChange();
  const [signal, set] = useState("");
  return (
    <div className="fl-fields fl-result">
      {step.kind === "ai" && <p>{step.prompt}</p>}
      {r.error && !pending && <div className="rd">{explain(r.error)}</div>}
      {step.kind === "wait" && r.wakeAt && r.endedAt === undefined && (
        <span className="k2">
          {w.until} {stamp(r.wakeAt)}
        </span>
      )}
      {step.kind === "signal" && r.state === "sleep" && (
        <div className="fl-line">
          <input
            className="fld sm sp"
            aria-label={w.signalText}
            placeholder={step.channel}
            value={signal}
            onChange={(e) => set(e.target.value)}
          />
          <Button
            disabled={busy || !signal.trim()}
            onClick={() =>
              void change((api) =>
                api.signal({
                  flowId: run.flowId,
                  runId: run.runId,
                  channel: step.channel,
                  value: signal,
                }),
              )
            }
          >
            {w.signal}
          </Button>
        </div>
      )}
      {Object.entries(data).map(([key, value]) => (
        <div className="fl-data" key={key}>
          <b className="k2 t12">
            {step.kind === "ai" && step.output ? key : key === "text" ? w.result : fieldName(key)}
          </b>
          <pre>
            {typeof value === "boolean" ? (value ? w.yes : w.no) : String(value) || w.noData}
          </pre>
        </div>
      ))}
      <div className="fl-line">
        <span className="k2 t12 n">
          {stamp(r.startedAt)} · {w.attempt(r.attempt)}
        </span>
        <span className="sp" />
        {r.taskId && (
          <Button
            size="sm"
            kind="outline"
            onClick={() => {
              if (r.taskId) go({ page: "task", taskId: r.taskId });
            }}
          >
            {w.open}
          </Button>
        )}
        {r.childId && (
          <Button
            size="sm"
            onClick={() => {
              if (r.childId) open(r.childId);
            }}
          >
            {w.child}
          </Button>
        )}
        {valid && (
          <Button size="sm" onClick={retry}>
            {w.retry}
          </Button>
        )}
      </div>
      {pending && <Answer run={run} step={step} r={r} />}
    </div>
  );
}
export function RunPanel({
  runId,
  initial,
  open,
  close,
  flows,
  back,
}: {
  runId: string;
  initial?: string;
  open: (id: string) => void;
  close: () => void;
  flows: Flow[];
  back?: (f: Flow) => void;
}) {
  const {
    data: run,
    error,
    retry,
  } = useFlows(useCallback((api: API) => api.read({ runId }), [runId]));
  const [selected, set] = useState<string>();
  const [replay, choose] = useState<string>();
  const [editing, edit] = useState(false);
  const [title, name] = useState(""),
    [tags, tag] = useState("");
  const { busy, change } = useChange();
  const flow = flows.find((f) => f.flowId === run?.flowId);
  const token =
    selected ??
    (initial ? run?.receipts.findLast((r) => r.stepId === initial)?.token : undefined) ??
    run?.receipts.find((r) => r.state === "ask" || r.state === "unknown")?.token ??
    run?.receipts.findLast((r) => r.error)?.token ??
    run?.receipts.at(-1)?.token;
  useEffect(() => {
    if (token) document.getElementById(`flow-${token}`)?.scrollIntoView({ block: "nearest" });
  }, [token]);
  return (
    <Sheet className="fl-sheet" label={w.read} width={640} onClose={close}>
      <div className="fl-line">
        {back && flow && <IconButton icon="cl" label={w.back} onClick={() => back(flow)} />}
        <h3 className="el">{run?.title ?? w.read}</h3>
        {run && (
          <IconButton
            icon="pen"
            size="sm"
            label={w.rename}
            onClick={() => {
              name(run.title);
              tag(run.tags.join("，"));
              edit(true);
            }}
          />
        )}
        <span className="sp" />
        {run &&
          run.endedAt === undefined &&
          !run.receipts.some(
            (r) => r.token === token && (r.state === "ask" || r.state === "unknown"),
          ) && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void change((api) => api.stop({ runId }))}
            >
              {w.stop}
            </Button>
          )}
        <IconButton label={w.close} icon="x" onClick={close} />
      </div>
      {!run || error ? (
        <Loading error={error} retry={retry} />
      ) : (
        <>
          <div className="fl-line fl-label k2">
            <Status state={run.state} />
            {states[run.state]} · {stamp(run.startedAt)} · {w.version(run.revision)} {run.subject}
            <span className="el">{run.tags.join(" · ")}</span>
          </div>
          {run.reason && <div className="fl-label">{explain(run.reason)}</div>}
          <div className="gp fl-list">
            {run.receipts.map((r, i) => {
              const step = flowStep(run, r.stepId);
              if (!step) return null;
              return (
                <div className="fl-item" key={r.token} id={`flow-${r.token}`}>
                  <button
                    type="button"
                    className="sr"
                    aria-expanded={token === r.token}
                    onClick={() => set(token === r.token ? "" : r.token)}
                  >
                    <span className="fl-num">{i + 1}</span>
                    <b className="el">{step.title}</b>
                    <span className="k2 t12">{types[step.kind]}</span>
                    {r.endedAt && r.endedAt < run.startedAt && (
                      <span className="k2 t12">{w.reused}</span>
                    )}
                    <span className="v">
                      <Status state={r.state} />
                      {progress[r.state]}
                    </span>
                  </button>
                  {token === r.token && (
                    <Result run={run} r={r} step={step} retry={() => choose(step.id)} open={open} />
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {replay && flow && (
        <Dialog
          title={w.retryTitle}
          body={w.retryHint}
          confirm={w.retry}
          busy={busy}
          onClose={() => choose(undefined)}
          onConfirm={() =>
            void change(async (api) => {
              const result = await api.retry({
                runId,
                stepId: replay,
                requestId: crypto.randomUUID(),
                revision: flow.revision,
              });
              open(result.runId);
            })
          }
        />
      )}
      {editing && (
        <Dialog
          title={w.rename}
          busy={busy}
          disabled={!title.trim()}
          confirm={w.save}
          onClose={() => edit(false)}
          onConfirm={() =>
            void change(async (api) => {
              await api.rename({ runId, title, tags: words(tags) });
              edit(false);
            })
          }
        >
          <input
            className="fld fl-title"
            aria-label={w.editTitle}
            value={title}
            onChange={(e) => name(e.target.value)}
          />
          <input
            className="fld fl-title"
            aria-label={w.tags}
            placeholder={w.tags}
            value={tags}
            onChange={(e) => tag(e.target.value)}
          />
        </Dialog>
      )}
    </Sheet>
  );
}
