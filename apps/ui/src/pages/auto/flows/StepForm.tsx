import type { Flow, FlowAction, FlowDefinition, FlowStep } from "@olivercode/contracts";
import { useState } from "react";
import { Button, Icon, IconButton, Segmented, Toggle } from "../../../kit/basic.tsx";
import { options } from "../../tools/common.tsx";
import { Field, Menu, Repository } from "./Common.tsx";
import { addStep, fields, useRowKeys, words } from "./model.ts";
import { checks, outputTypes, types, w } from "./text.ts";

type Props = {
  step: FlowStep;
  before: FlowStep[];
  after: FlowStep[];
  trigger: FlowDefinition["trigger"];
  others: Flow[];
  change: (step: FlowStep) => void;
};
function localTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function AiFields({
  step,
  change,
}: {
  step: Extract<FlowStep, { kind: "ai" }>;
  change: Props["change"];
}) {
  const list = Object.entries(step.output ?? {});
  const rows = useRowKeys(list.length);
  const save = (entries: typeof list) =>
    change({ ...step, output: entries.length ? Object.fromEntries(entries) : undefined });
  const [error, setError] = useState(false);
  return (
    <>
      <Field label={w.prompt}>
        <textarea
          className="fld"
          rows={3}
          value={step.prompt}
          onChange={(e) => change({ ...step, prompt: e.target.value })}
        />
      </Field>
      <div className="fl-line">
        <span className="k2">{w.returnFields}</span>
        <Button
          size="sm"
          onClick={() => {
            let key = w.result;
            while (step.output && Object.hasOwn(step.output, key)) key += "2";
            rows.append();
            save([...list, [key, "string"]]);
          }}
        >
          <Icon name="plus" size="xs" />
          {w.addField}
        </Button>
        <span className="sp" />
        {w.copy}
        <Toggle
          label={w.copy}
          checked={!!step.copy}
          onChange={(copy) => change({ ...step, copy })}
        />
      </div>
      {list.map(([name, type], index) => (
        <div className="fl-line" key={rows.keys[index]}>
          <input
            className="fld sm sp"
            aria-label={w.preview}
            value={name}
            onChange={(e) => {
              const next = e.target.value;
              if (next !== name && list.some(([k]) => k === next)) {
                setError(true);
                return;
              }
              setError(false);
              save(list.with(index, [next, type]));
            }}
          />
          <Menu
            label={w.returnFields}
            value={type}
            items={options(outputTypes)}
            onChange={(t) => save(list.with(index, [name, t]))}
          />
          <IconButton
            icon="x"
            size="sm"
            label={w.removeField}
            onClick={() => {
              rows.drop(index);
              save(list.filter(([k]) => k !== name));
            }}
          />
        </div>
      ))}
      {error && (
        <span className="rd" role="alert">
          {w.invalid}
        </span>
      )}
    </>
  );
}
function compare(text: string) {
  if (text === "true" || text === "false") return text === "true";
  if (text === "null") return null;
  return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) ? Number(text) : text;
}
export function StepForm({ step: s, before, after, trigger, others, change }: Props) {
  const refs = fields(before, trigger);
  const kind = s.kind === "branch" ? refs.find((item) => item.value === s.field)?.type : undefined;
  const numbers = refs.filter((item) => item.type === "number" || item.type === "unknown");
  const choices = [
    ...after.map((target) => ({ value: target.id, label: target.title })),
    { value: "end", label: w.end },
  ];
  const ai = s.kind === "ai" ? s : undefined;
  return (
    <div className="fl-fields">
      <Field label={w.name}>
        <input
          className="fld sm"
          value={s.title}
          onChange={(e) => change({ ...s, title: e.target.value })}
        />
      </Field>
      {ai && <AiFields step={ai} change={change} />}
      {s.kind === "command" && (
        <Field label={w.command}>
          <textarea
            className="fld m"
            dir="ltr"
            value={s.command}
            onChange={(e) => change({ ...s, command: e.target.value })}
          />
        </Field>
      )}
      {s.kind === "ask" && (
        <>
          <Field label={w.question}>
            <textarea
              className="fld"
              rows={2}
              value={s.question}
              onChange={(e) => change({ ...s, question: e.target.value })}
            />
          </Field>
          <div className="fl-line">
            <input
              className="fld sm sp"
              aria-label={w.choices}
              placeholder={w.choices}
              defaultValue={s.choices
                ?.map((c) => c.label)
                .join("、")
                .replaceAll("、", "，")}
              onChange={(e) => {
                const labels = words(e.target.value);
                change({
                  ...s,
                  choices: labels.length
                    ? labels.map((label) => s.choices?.find((c) => c.label === label) ?? { label })
                    : undefined,
                });
              }}
            />
            {w.required}
            <Toggle
              label={w.required}
              checked={!!s.requireAnswer}
              onChange={(requireAnswer) => change({ ...s, requireAnswer })}
            />
          </div>
        </>
      )}
      {s.kind === "wait" && (
        <div className="fl-line">
          <Segmented
            size="sm"
            label={types.wait}
            value={s.until === undefined ? "for" : "until"}
            options={[
              { label: w.duration, value: "for" },
              { label: w.until, value: "until" },
            ]}
            onChange={(v) =>
              change({
                ...s,
                forMs: v === "for" ? 60000 : undefined,
                until: v === "until" ? Date.now() + 3600000 : undefined,
              })
            }
          />
          {s.until === undefined ? (
            <Field label={w.seconds}>
              <input
                className="fld sm"
                type="number"
                min={1}
                value={(s.forMs ?? 0) / 1000}
                onChange={(e) => change({ ...s, forMs: Number(e.target.value) * 1000 })}
              />
            </Field>
          ) : (
            <input
              className="fld sm"
              type="datetime-local"
              aria-label={w.until}
              value={localTime(s.until)}
              onChange={(e) => {
                if (e.target.value) change({ ...s, until: Date.parse(e.target.value) });
              }}
            />
          )}
        </div>
      )}
      {s.kind === "branch" && (
        <>
          <div className="fl-line">
            <Menu
              label={w.field}
              value={s.field}
              items={refs}
              onChange={(field) => {
                const type = refs.find((item) => item.value === field)?.type;
                change({
                  ...s,
                  field,
                  equals:
                    type === "number" ? 0 : type === "boolean" ? true : type === "null" ? null : "",
                });
              }}
            />
            <span>{w.value}</span>
            {kind === "boolean" ? (
              <Segmented
                label={w.value}
                value={s.equals ? "yes" : "no"}
                size="sm"
                options={[
                  { value: "yes", label: w.yes },
                  { value: "no", label: w.no },
                ]}
                onChange={(v) => change({ ...s, equals: v === "yes" })}
              />
            ) : (
              <input
                key={s.field}
                className="fld sm sp"
                aria-label={w.value}
                disabled={kind === "null"}
                defaultValue={String(s.equals)}
                onChange={(e) =>
                  change({
                    ...s,
                    equals: kind === "string" ? e.target.value : compare(e.target.value),
                  })
                }
              />
            )}
          </div>
          <div className="fl-line">
            {w.branchTrue}
            <Menu
              label={w.branchTrue}
              value={s.yes}
              items={choices}
              onChange={(yes) => change({ ...s, yes })}
            />
            {w.branchFalse}
            <Menu
              label={w.branchFalse}
              value={s.no}
              items={choices}
              onChange={(no) => change({ ...s, no })}
            />
          </div>
        </>
      )}
      {s.kind === "checks" && (
        <>
          <Repository value={s.scope} onChange={(scope) => change({ ...s, scope })} />
          <div className="fl-line">
            {numbers.length > 0 && (
              <Menu
                label={w.numberSource}
                value={
                  typeof s.number === "string" && numbers.some((n) => n.value === s.number)
                    ? s.number
                    : ""
                }
                items={[{ value: "", label: w.enterNumber }, ...numbers]}
                onChange={(v) => change({ ...s, number: v })}
              />
            )}
            {!numbers.some((n) => n.value === s.number) && (
              <Field label={w.pullNumber}>
                <input
                  className="fld sm"
                  value={s.number}
                  onChange={(e) =>
                    change({
                      ...s,
                      number: /^\d+$/.test(e.target.value)
                        ? Number(e.target.value)
                        : e.target.value,
                    })
                  }
                />
              </Field>
            )}
            <Menu
              label={w.until}
              value={s.until}
              items={options(checks)}
              onChange={(until) => change({ ...s, until })}
            />
          </div>
        </>
      )}
      {s.kind === "call" && (
        <Menu
          label={types.call}
          value={s.flowId}
          items={others.map((f) => ({ value: f.flowId, label: f.definition.title }))}
          onChange={(flowId) => change({ ...s, flowId })}
        />
      )}
      {s.kind === "signal" && (
        <Field label={w.channel}>
          <input
            className="fld sm"
            value={s.channel}
            onChange={(e) => change({ ...s, channel: e.target.value })}
          />
        </Field>
      )}
      {s.kind === "remember" && (
        <div className="fl-line">
          <Field label={w.memory}>
            <input
              className="fld sm"
              value={s.key}
              onChange={(e) => change({ ...s, key: e.target.value })}
            />
          </Field>
          <Menu
            label={types.remember}
            items={[{ value: "", label: w.readOnly }, ...refs]}
            value={s.value ?? ""}
            onChange={(v) => change({ ...s, value: v || undefined })}
          />
        </div>
      )}
      {s.kind === "finish" && (
        <div className="fl-line">
          <input
            className="fld sm sp"
            aria-label={w.why}
            placeholder={w.why}
            value={s.reason}
            onChange={(e) => change({ ...s, reason: e.target.value })}
          />
          {w.skip}
          <Toggle label={w.skip} checked={!!s.skip} onChange={(skip) => change({ ...s, skip })} />
        </div>
      )}
      {s.kind === "parallel" && (
        <>
          {s.actions.map((a, i) => (
            <details key={a.id} className="fl-child">
              <summary>
                {a.title} · {types[a.kind]}
              </summary>
              <StepForm
                step={a}
                before={before}
                after={[]}
                others={others}
                trigger={trigger}
                change={(v) => change({ ...s, actions: s.actions.with(i, v as FlowAction) })}
              />
              {s.actions.length > 2 && (
                <Button
                  size="sm"
                  onClick={() => change({ ...s, actions: s.actions.filter((item) => item !== a) })}
                >
                  {w.remove}
                </Button>
              )}
            </details>
          ))}
          <Menu
            label={w.add}
            value=""
            items={options(types).filter((o) =>
              ["ai", "command", "ask", "wait", "checks", "call", "signal"].includes(o.value),
            )}
            onChange={(kind) => {
              if (kind) change({ ...s, actions: [...s.actions, addStep(kind) as FlowAction] });
            }}
          />
        </>
      )}
      {(s.kind === "ai" || s.kind === "ask" || s.kind === "call") && refs.length > 0 && (
        <div className="fl-line fl-wrap">
          <span className="k2">{w.source}</span>
          {refs.map(({ value, label }) => (
            <label key={value} className="fl-check">
              <input
                type="checkbox"
                checked={s.from?.includes(value) ?? false}
                onChange={(e) =>
                  change({
                    ...s,
                    from: e.target.checked
                      ? [...(s.from ?? []), value]
                      : s.from?.filter((f) => f !== value),
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {s.kind !== "finish" && (
        <details className="fl-advanced">
          <summary>{w.detail}</summary>
          <div className="fl-inline">
            {(
              ["retries", "intervalMs", "timeoutMs", ...(ai ? ["quietMs" as const] : [])] as const
            ).map((key) => {
              const value = key === "quietMs" ? ai?.quietMs : s[key];
              const scale = key === "retries" ? 1 : 1000;
              return (
                <Field
                  key={key}
                  label={
                    {
                      retries: w.retries,
                      intervalMs: w.pauseSeconds,
                      timeoutMs: w.timeout,
                      quietMs: w.quiet,
                    }[key]
                  }
                >
                  <input
                    className="fld sm"
                    min={0}
                    type="number"
                    value={value === undefined ? "" : value / scale}
                    onChange={(e) =>
                      change({
                        ...s,
                        [key]: e.target.value ? Number(e.target.value) * scale : undefined,
                      })
                    }
                  />
                </Field>
              );
            })}
          </div>
          {after.length > 0 && (
            <div className="fl-line">
              {s.kind !== "branch" && (
                <>
                  {w.next}
                  <Menu
                    label={w.next}
                    value={s.next ?? ""}
                    items={[{ label: w.order, value: "" }, ...choices]}
                    onChange={(v) => change({ ...s, next: v || undefined })}
                  />
                </>
              )}
              {w.error}
              <Menu
                label={w.error}
                value={s.onFailure ?? ""}
                items={[{ label: w.fail, value: "" }, ...choices]}
                onChange={(v) => change({ ...s, onFailure: v || undefined })}
              />
            </div>
          )}
        </details>
      )}
    </div>
  );
}

export function StepList({
  value,
  others,
  onChange,
  initial,
}: {
  value: FlowDefinition;
  others: Flow[];
  onChange: (f: FlowDefinition) => void;
  initial?: string;
}) {
  const [open, set] = useState(initial);
  const { steps, trigger } = value;
  const [drag, setDrag] = useState<number>();
  function move(i: number, to: number) {
    const item = steps[i];
    if (!item || to < 0 || to >= steps.length || i === to) return;
    const next = [...steps];
    next.splice(i, 1);
    next.splice(to, 0, item);
    onChange({ ...value, steps: next });
  }
  return (
    <>
      <div className="fl-line fl-label">
        <b>{w.steps}</b>
        <span className="sp" />
        <Menu
          label={w.add}
          value=""
          items={options(types)}
          onChange={(kind) => {
            if (kind) {
              const item = addStep(kind);
              onChange({ ...value, steps: [...steps, item] });
              set(item.id);
            }
          }}
        />
      </div>
      <div className="gp fl-list">
        {steps.map((step, i) => (
          <div key={step.id} className="fl-item">
            <div className="fl-line fl-summary">
              <span className="fl-num n">{i + 1}</span>
              <button
                type="button"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", step.id);
                  setDrag(i);
                }}
                onDragEnd={() => setDrag(undefined)}
                onDragOver={(e) => {
                  if (drag !== undefined) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag !== undefined) move(drag, i);
                  setDrag(undefined);
                }}
                className="sp fl-line"
                aria-expanded={open === step.id}
                onClick={() => set(open === step.id ? undefined : step.id)}
              >
                <b className="el">{step.title || types[step.kind]}</b>
                <span className="sp" />
                <span className="k2 t12">{types[step.kind]}</span>
                <Icon name={open === step.id ? "cd" : "cr"} size="xs" />
              </button>
              <IconButton
                size="sm"
                icon="up"
                disabled={!i}
                label={w.moveUp}
                onClick={() => move(i, i - 1)}
              />
              <IconButton
                size="sm"
                icon="up"
                className="fl-down"
                disabled={i === steps.length - 1}
                label={w.moveDown}
                onClick={() => move(i, i + 1)}
              />
              <IconButton
                size="sm"
                icon="trash"
                label={w.remove}
                disabled={steps.length === 1}
                onClick={() => onChange({ ...value, steps: steps.filter((s) => s !== step) })}
              />
            </div>
            {open === step.id && (
              <StepForm
                step={step}
                trigger={trigger}
                before={steps.slice(0, i)}
                after={steps.slice(i + 1)}
                others={others}
                change={(next) => onChange({ ...value, steps: steps.with(i, next) })}
              />
            )}
          </div>
        ))}
      </div>
      <div className="fl-line fl-label">
        {w.after}
        <span className="sp" />
        {value.cleanup ? (
          <IconButton
            size="sm"
            icon="trash"
            label={w.remove}
            onClick={() => onChange({ ...value, cleanup: undefined })}
          />
        ) : (
          <Menu
            label={w.add}
            value=""
            items={options({ ai: types.ai, command: types.command })}
            onChange={(kind) => {
              if (kind) onChange({ ...value, cleanup: addStep(kind) as FlowDefinition["cleanup"] });
            }}
          />
        )}
      </div>
      {value.cleanup && (
        <div className="gp">
          <StepForm
            step={value.cleanup}
            trigger={trigger}
            before={steps}
            after={[]}
            others={others}
            change={(v) => onChange({ ...value, cleanup: v as FlowDefinition["cleanup"] })}
          />
        </div>
      )}
    </>
  );
}
