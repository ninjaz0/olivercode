import {
  type AgentStatus,
  type AppSettings,
  maxTextCalls,
  type TextModel,
  TextPurpose,
  type TextService,
  textDay,
} from "@olivercode/contracts";
import { useCallback, useEffect } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { flow as f } from "../../app/workflows.ts";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { sameModel, serviceOptions, useServices } from "../../writing/models.ts";
import { w as writing } from "../../writing/text.ts";
import { Select } from "./Controls.tsx";
import { shared, words as w } from "./text.ts";
import { usePreferences, useRead } from "./useAction.ts";

export function modelOptions(agents: AgentStatus[], services: TextService[]) {
  const options: Array<{ label: string; hint?: string; value: TextModel }> = [
    { label: f.off, value: { mode: "off" } },
    { label: f.cheap, hint: f.cheapHint, value: { mode: "cheap" } },
  ];
  for (const a of agents) {
    if (!a.capabilities.textOnly || a.installed === false) continue;
    for (const model of a.models) {
      const base = `${agentName(a.agentId)} · ${model.name}`;
      const label = options.some((o) => o.label === base)
        ? `${base} · ${a.agentId} / ${model.id}`
        : base;
      options.push({ label, value: { mode: "model", agentId: a.agentId, modelId: model.id } });
    }
  }
  return [...options, ...serviceOptions(services)];
}
export function TextLimits({ agents }: { agents: AgentStatus[] }) {
  const { engine } = useClient();
  const { settings, save, saving } = usePreferences();
  const toast = useToast();
  const query = useCallback(async () => {
    const report = await engine.request({ type: "usage", bucket: "day", ...textDay(Date.now()) });
    if (report.type !== "usage") throw new Error("invalid_response");
    const calls: Partial<AppSettings["textLimits"]> = {};
    for (const item of report.smallJobs ?? [])
      calls[item.purpose] = (calls[item.purpose] ?? 0) + item.calls;
    return calls;
  }, [engine]);
  const { result, retry } = useRead(query);
  useEffect(() => {
    let timer: number;
    const schedule = () => {
      const now = Date.now();
      timer = window.setTimeout(
        () => {
          void retry();
          schedule();
        },
        textDay(now).to - now + 100,
      );
    };
    schedule();
    window.addEventListener("focus", retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", retry);
    };
  }, [retry]);
  const options = modelOptions(agents, useServices().result ?? []);
  const { textLimits: limits, textModels } = settings;
  return (
    <>
      <div className="sr">
        <span>
          {f.jobsHint}
          <small>{w.dailyHint}</small>
        </span>
        {result === null && (
          <Button size="sm" onClick={() => void retry()}>
            {shared.retry}
          </Button>
        )}
      </div>
      {TextPurpose.options.map((purpose) => {
        const name = w.purposes[purpose];
        const limit = limits[purpose];
        const current = textModels[purpose] ?? { mode: "off" };
        const selected = options.find(({ value }) => sameModel(value, current));
        return (
          <div className="sr oc-job" key={purpose}>
            <span>
              {name}
              <small>
                {result
                  ? w.usedToday(result[purpose] ?? 0)
                  : result === null
                    ? w.usageFailed
                    : shared.loading}
              </small>
              {purpose === "suggestion" && <small>{f.suggestHint}</small>}
            </span>
            <span className="v">
              <Select
                label={name}
                value={
                  selected?.label ??
                  (current.mode === "service"
                    ? writing.inactive
                    : current.mode === "model"
                      ? current.modelId
                      : f.off)
                }
                options={options}
                onChange={(v) => void save({ textModels: { ...textModels, [purpose]: v } })}
              />
            </span>
            <label className="f t12 k2">
              {f.daily}
              <input
                key={limit}
                aria-label={w.limitFor(name)}
                className="text-limit"
                type="number"
                min={0}
                max={maxTextCalls}
                required
                disabled={saving}
                defaultValue={limit}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Escape") event.currentTarget.value = String(limit);
                  event.currentTarget.blur();
                }}
                onBlur={(event) => {
                  const input = event.currentTarget;
                  if (!input.validity.valid) {
                    input.value = String(limit);
                    toast(w.badLimit(maxTextCalls));
                    return;
                  }
                  const next = input.valueAsNumber;
                  if (next === limit) return;
                  void save({ textLimits: { ...limits, [purpose]: next } }).then((ok) => {
                    if (!ok) input.value = String(limit);
                  });
                }}
              />
            </label>
          </div>
        );
      })}
    </>
  );
}
