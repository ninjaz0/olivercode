import type { Flow, FlowHook } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { Button, Icon, IconButton, Toggle } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { options } from "../../tools/common.tsx";
import { Field, Loading, Menu } from "./Common.tsx";
import { type API, stamp, useChange, useFlows, useRowKeys } from "./model.ts";
import { deliveries, explain, operators, w } from "./text.ts";

export function HookFields({
  hook: h,
  change,
}: {
  hook: FlowHook;
  change: (value: FlowHook) => void;
}) {
  const { conditions, fields } = h;
  const conditionKeys = useRowKeys(conditions.length),
    fieldKeys = useRowKeys(fields.length);
  return (
    <>
      <details className="sr fl-hook-detail">
        <summary>{w.signature} · HMAC-SHA256</summary>
        <div className="fl-inline">
          <Field label={w.signatureHeader}>
            <input
              className="fld sm"
              value={h.header}
              onChange={(e) => change({ ...h, header: e.target.value })}
            />
          </Field>
          <Field label={w.prefix}>
            <input
              className="fld sm"
              value={h.prefix}
              onChange={(e) => change({ ...h, prefix: e.target.value })}
            />
          </Field>
          <Field label={w.encoding}>
            <Menu
              label={w.encoding}
              value={h.encoding}
              items={options({ base64: "Base64", hex: "Hex" })}
              onChange={(encoding) => change({ ...h, encoding })}
            />
          </Field>
        </div>
      </details>
      <div className="sr">
        {w.filter}
        <div className="v">
          <Button
            size="sm"
            onClick={() => {
              conditionKeys.append();
              change({
                ...h,
                conditions: [...conditions, { path: "action", op: "equals", value: "opened" }],
              });
            }}
          >
            <Icon name="plus" size="xs" />
            {w.addCondition}
          </Button>
        </div>
      </div>
      {conditions.map((item, i) => (
        <div className="sr fl-inline" key={conditionKeys.keys[i]}>
          <input
            className="fld sm"
            aria-label={w.path}
            value={item.path}
            onChange={(e) =>
              change({ ...h, conditions: conditions.with(i, { ...item, path: e.target.value }) })
            }
          />
          <Menu
            label={w.filter}
            value={item.op}
            items={options(operators)}
            onChange={(op) => change({ ...h, conditions: conditions.with(i, { ...item, op }) })}
          />
          {item.op !== "exists" && (
            <input
              className="fld sm"
              aria-label={w.value}
              value={item.value}
              onChange={(e) =>
                change({ ...h, conditions: conditions.with(i, { ...item, value: e.target.value }) })
              }
            />
          )}
          <IconButton
            size="sm"
            icon="x"
            label={w.remove}
            onClick={() => {
              conditionKeys.drop(i);
              change({ ...h, conditions: conditions.filter((c) => c !== item) });
            }}
          />
        </div>
      ))}
      <div className="sr">
        {w.assignment}
        <div className="v">
          <Button
            size="sm"
            onClick={() => {
              fieldKeys.append();
              change({
                ...h,
                fields: [...fields, { path: "title", name: "title", required: true }],
              });
            }}
          >
            <Icon name="plus" size="xs" />
            {w.addField}
          </Button>
        </div>
      </div>
      {fields.map((item, i) => (
        <div className="sr fl-inline" key={fieldKeys.keys[i]}>
          <input
            className="fld sm"
            aria-label={w.path}
            value={item.path}
            onChange={(e) =>
              change({ ...h, fields: fields.with(i, { ...item, path: e.target.value }) })
            }
          />
          <span>{w.alias}</span>
          <input
            className="fld sm"
            aria-label={w.alias}
            value={item.name}
            onChange={(e) =>
              change({ ...h, fields: fields.with(i, { ...item, name: e.target.value }) })
            }
          />
          <label className="fl-check">
            <input
              type="checkbox"
              checked={item.required}
              onChange={(e) =>
                change({ ...h, fields: fields.with(i, { ...item, required: e.target.checked }) })
              }
            />
            {w.requiredField}
          </label>
          <IconButton
            size="sm"
            icon="x"
            label={w.removeField}
            onClick={() => {
              fieldKeys.drop(i);
              change({ ...h, fields: fields.filter((c) => c !== item) });
            }}
          />
        </div>
      ))}
      <div className="sr">
        {w.dedupe}
        <input
          className="fld sm sp"
          aria-label={w.event}
          placeholder={w.event}
          value={h.eventPath ?? ""}
          onChange={(e) => change({ ...h, eventPath: e.target.value || undefined })}
        />
      </div>
      <div className="sr">
        {w.merge}
        <div className="v">
          <Toggle
            label={w.merge}
            checked={!!h.merge}
            onChange={(on) =>
              change({ ...h, merge: on ? { path: "number", seconds: 120 } : undefined })
            }
          />
        </div>
      </div>
      {h.merge && (
        <div className="sr fl-inline">
          <Field label={w.object}>
            <input
              className="fld sm"
              value={h.merge.path}
              onChange={(e) =>
                change({ ...h, merge: { path: e.target.value, seconds: h.merge?.seconds ?? 120 } })
              }
            />
          </Field>
          <Field label={w.window}>
            <input
              className="fld sm"
              type="number"
              min={10}
              max={3600}
              value={h.merge.seconds}
              onChange={(e) =>
                change({
                  ...h,
                  merge: { path: h.merge?.path ?? "", seconds: Number(e.target.value) },
                })
              }
            />
          </Field>
        </div>
      )}
    </>
  );
}
export function HookPanel({
  flow,
  close,
  open,
}: {
  flow: Flow;
  close: () => void;
  open: (id: string) => void;
}) {
  const { flowId, revision } = flow;
  const { data, error, retry } = useFlows(
    useCallback((api: API) => api.hook({ flowId }), [flowId]),
  );
  const { busy, change } = useChange();
  const [secret, set] = useState("");
  const toast = useToast();
  const trigger = flow.definition.trigger;
  const save = (rotate: boolean) =>
    void change(async (api) => {
      await api.configure({ flowId, revision, secret: secret || undefined, rotate });
      set("");
      retry();
      toast(w.saved);
    });
  return (
    <Sheet label={w.hook} width={570} className="fl-sheet" onClose={close}>
      <div className="fl-line">
        <h3>{w.hook}</h3>
        <span className="sp" />
        <IconButton label={w.close} icon="x" onClick={close} />
      </div>
      <div className="fl-label k2">{flow.definition.title}</div>
      {!data || error ? (
        <Loading error={error} retry={retry} />
      ) : (
        <>
          <div className="gp">
            {data.url && (
              <div className="sr">
                <span>{w.address}</span>
                <input
                  className="fld sm sp m"
                  readOnly
                  value={data.url}
                  aria-label={w.address}
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  size="sm"
                  onClick={() =>
                    void navigator.clipboard.writeText(data.url ?? "").then(
                      () => toast(w.copied),
                      () => toast(w.copyFailed),
                    )
                  }
                >
                  {w.copyUrl}
                </Button>
                <Button size="sm" disabled={busy} onClick={() => save(true)}>
                  {w.rotate}
                </Button>
              </div>
            )}
            {trigger.kind === "hook" && (
              <div className="sr">
                {w.signature}
                <span className="v m t12">
                  {trigger.header} · {trigger.prefix} · {trigger.encoding}
                </span>
              </div>
            )}
            <div className="sr">
              {w.key}
              <input
                type="password"
                className="fld sm sp"
                autoComplete="new-password"
                aria-label={w.key}
                value={secret}
                placeholder={data.url ? w.keyHint : w.keyPrompt}
                onChange={(e) => set(e.target.value)}
              />
              <Button
                kind="primary"
                size="sm"
                disabled={!secret || busy}
                onClick={() => save(false)}
              >
                {w.save}
              </Button>
            </div>
          </div>
          <div className="fl-label t12 k2">
            {w.limit} {data.storage === "memory" && w.memoryOnly}
          </div>
          {data.problem && <p role="alert">{explain(data.problem)}</p>}
          <b className="fl-label">{w.recent}</b>
          <div className="gp">
            {data.deliveries.map((d) => (
              <div key={d.deliveryId ?? d.at} className="sr">
                <span className="k2 n t12">{stamp(d.at)}</span>
                <b>{deliveries[d.status]}</b>
                <span className="sp k2">
                  {explain(d.reason)}
                  {d.until && d.until > d.at ? `${w.mergedUntil} ${stamp(d.until)}` : ""}
                </span>
                {d.runId && (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (d.runId) open(d.runId);
                    }}
                  >
                    {w.view}
                  </Button>
                )}
              </div>
            ))}
            {!data.deliveries.length && <div className="sr k2">{w.noDeliveries}</div>}
          </div>
        </>
      )}
    </Sheet>
  );
}
