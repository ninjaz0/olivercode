import type { Quota, UsageFilter, UsageModel, UsageReport } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { meters } from "../../app/quota.ts";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Avatar, agentIcon, agentName } from "../../app/shared.tsx";
import { useApp } from "../../app/store.ts";
import { text as common } from "../../app/text.ts";
import { Button, Empty, Meter, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { useRead } from "../settings/useAction.ts";
import { format, tokensOf } from "./series.ts";
import { text } from "./text.ts";
import "./usage.css";

type Close = { onClose: () => void };
function QuotaChecks({ agentId }: { agentId: string }) {
  const tasks = useApp((s) => s.tasks);
  const { settings } = useSettings();
  return Array.from(tasks.values(), (task) => {
    if (
      task.agentId !== agentId ||
      task.sideOf ||
      task.box !== "active" ||
      task.state !== "quota_exhausted"
    )
      return null;
    const retry = task.quotaRetry;
    const at =
      retry?.at ?? (task.autoResume && task.resetsAt ? Date.parse(task.resetsAt) : undefined);
    const note = task.quotaNotice
      ? text.checkStopped[task.quotaNotice]
      : at && Number.isFinite(at)
        ? text.nextCheck(
            new Date(at).toLocaleString("zh-CN", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: settings.clock === "local" ? undefined : settings.clock === "12",
            }),
            retry?.attempt,
          )
        : undefined;
    return note ? (
      <div key={task.taskId} className="usage-check">
        <button
          type="button"
          className="bl el"
          onClick={() => go({ page: "task", taskId: task.taskId })}
        >
          {task.title || text.viewTask}
        </button>
        <div className="k2 t12">{note}</div>
      </div>
    ) : null;
  });
}
export function QuotaCard({
  id,
  quota,
  modelId,
  checks,
}: {
  id: string;
  quota: Quota;
  modelId?: string;
  checks?: boolean;
}) {
  const { settings } = useSettings();
  const left = settings.quotaDisplay === "left";
  const own = poolsFor(quota, modelId);
  const account = modelId && own.kind === "known" && own.pools.some((p) => !p.modelIds?.length);
  const list = meters(own, settings.quotaDisplay);
  return (
    <section className="gp">
      <div className="f">
        <Avatar icon={agentIcon(id)} />
        <b className="el">{agentName(id)}</b>
        <span className="sp" />
        <span className="k2 t12">
          {quota.kind === "known" && quota.plan ? text.plan(quota.plan) : text.noPlan}
        </span>
      </div>
      {modelId && (
        <div className="k2">
          {modelId}
          {account && text.account}
        </div>
      )}
      {!list.length && <div className="k3">{text.unknownQuota}</div>}
      {list.map((m) => (
        <div className="usage-meter" key={m.key}>
          <div className="f n">
            <span className="el k2" title={m.title}>
              {m.title}
            </span>
            <span className="sp" />
            <b>
              {m.value === common.unknown
                ? text.notKnown
                : left
                  ? text.remaining(m.value)
                  : text.used(m.value)}
            </b>
            <span className="k3 t12">
              {m.reset
                ? text.reset(
                    new Date(m.reset).toLocaleString("zh-CN", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: settings.clock === "local" ? undefined : settings.clock === "12",
                    }),
                  )
                : text.noReset}
            </span>
          </div>
          {m.percent !== undefined && <Meter percent={m.percent} low={m.low} />}
        </div>
      ))}
      {checks && <QuotaChecks agentId={id} />}
    </section>
  );
}
const modelKey = (m: UsageModel) => JSON.stringify([m.agentId, m.modelId]);
export function ModelPicker({
  filter,
  save,
  onClose,
}: { filter: UsageFilter; save: (models?: UsageModel[]) => void } & Close) {
  const { usage } = useClient();
  const { result, retry } = useRead(useCallback(() => usage.catalog({}), [usage]));
  const list = result?.models.filter((m) => !filter.excludedAgents?.includes(m.agentId)) ?? [];
  const [selected, setSelected] = useState(() => filter.models?.map(modelKey));
  const chosen = selected ? list.filter((m) => selected.includes(modelKey(m))) : list;
  return (
    <Sheet label={text.pick} width={400} onClose={onClose}>
      <h3>{text.pick}</h3>
      {result === null ? (
        <Button onClick={retry}>{text.retry}</Button>
      ) : !result ? (
        <Spinner />
      ) : !list.length ? (
        <Empty>{text.noModels}</Empty>
      ) : (
        <>
          <div className="usage-choices">
            {list.map((m) => {
              const key = modelKey(m);
              return (
                <label key={key} className="f">
                  <input
                    type="checkbox"
                    checked={!selected || selected.includes(key)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...chosen.map(modelKey), key]
                          : chosen.map(modelKey).filter((v) => v !== key),
                      )
                    }
                  />
                  <Avatar icon={agentIcon(m.agentId)} />
                  {agentName(m.agentId)} · {m.modelId ?? text.unknownModel}
                </label>
              );
            })}
          </div>
          <p>{text.filterHint}</p>
        </>
      )}
      <div className="bs">
        <Button onClick={() => save()}>{text.allModels}</Button>
        <Button onClick={onClose}>{text.cancel}</Button>
        <Button
          kind="primary"
          disabled={!chosen.length}
          onClick={() => save(chosen.length === list.length ? undefined : chosen)}
        >
          {text.apply}
        </Button>
      </div>
    </Sheet>
  );
}
function Highlights({ report, year }: { report: UsageReport; year: number }) {
  const agents = new Map<string, number>();
  const weekdays = new Map<number, number>();
  for (const { at, agents: parts } of report.buckets) {
    const day = new Date(at).getDay();
    for (const { agentId, amount } of parts) {
      const n = tokensOf(amount);
      agents.set(agentId, (agents.get(agentId) ?? 0) + n);
      weekdays.set(day, (weekdays.get(day) ?? 0) + n);
    }
  }
  const best = [...agents].sort((a, b) => b[1] - a[1])[0];
  const day = [...weekdays].sort((a, b) => b[1] - a[1])[0];
  const ranked = [...report.models]
    .sort((a, b) => tokensOf(b.amount) - tokensOf(a.amount))
    .slice(0, 3);
  return (
    <>
      <div className="usage-wrap">
        <span className="t12">OliverCode {year}</span>
        <b className="n">{report.completedTasks.toLocaleString("zh-CN")}</b>
        <span>{text.together}</span>
        <div className="usage-grid n">
          <span>
            <b>{report.buckets.length}</b>
            {text.activeDays}
          </span>
          <span>
            <b>{best ? format(tokensOf(report.total), true) : "—"}</b>
            {text.readWrite}
          </span>
          <span>
            <b>{day?.[1] ? text.weekday(day[0]) : "—"}</b>
            {text.busiest}
          </span>
          <span>
            <b>{best?.[1] ? agentName(best[0]) : "—"}</b>
            {text.favorite}
          </span>
        </div>
      </div>
      <div className="usage-ranking">
        {!!ranked.length && <b>{text.ranking}</b>}
        {ranked.map((m, i) => (
          <div className="f n" key={modelKey(m)}>
            <span className="k3">{i + 1}</span>
            <Avatar icon={agentIcon(m.agentId)} />
            <span className="el">{m.name ?? m.modelId ?? text.unknownModel}</span>
            <span className="sp" />
            {format(tokensOf(m.amount), true)}
          </div>
        ))}
        {!!report.unknownTurns && <div className="am">{text.missing(report.unknownTurns)}</div>}
        <div className="k3 t12">{text.localOnly}</div>
      </div>
    </>
  );
}
function YearData({ year }: { year: number }) {
  const { engine } = useClient();
  const {
    settings: {
      usage: { excludedAgents },
    },
  } = useSettings();
  const { result, retry } = useRead(
    useCallback(async () => {
      const result = await engine.request({
        type: "usage",
        bucket: "day",
        from: +new Date(year, 0, 1),
        to: Math.min(Date.now(), +new Date(year + 1, 0, 1)),
        filter: { excludedAgents },
      });
      if (result.type !== "usage") throw new Error("invalid_usage");
      return result;
    }, [engine, year, excludedAgents]),
  );
  if (result === null)
    return (
      <Empty>
        {text.error} <Button onClick={retry}>{text.retry}</Button>
      </Empty>
    );
  if (!result)
    return (
      <Empty>
        <Spinner /> {text.loading}
      </Empty>
    );
  if (!result.buckets.length) return <Empty>{text.empty}</Empty>;
  return <Highlights report={result} year={year} />;
}
export function YearReview({ onClose }: Close) {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const { usage } = useClient();
  const { result } = useRead(useCallback(() => usage.catalog({}), [usage]));
  const first = result?.since ? new Date(result.since).getFullYear() : thisYear;
  return (
    <Sheet className="usage-year" width={400} label={text.review} onClose={onClose}>
      <YearData key={year} year={year} />
      <div className="bs">
        <Button disabled={year <= first} onClick={() => setYear(year - 1)}>
          {text.previous}
        </Button>
        <b>{year}</b>
        <Button disabled={year >= thisYear} onClick={() => setYear(year + 1)}>
          {text.next}
        </Button>
        <span className="sp" />
        <Button kind="primary" onClick={onClose}>
          {text.close}
        </Button>
      </div>
    </Sheet>
  );
}

function poolsFor(quota: Quota, modelId?: string): Quota {
  if (quota.kind !== "known") return quota;
  const pools = quota.pools.filter(
    (p) => !modelId || !p.modelIds?.length || p.modelIds.includes(modelId),
  );
  return { ...quota, pools };
}

// Mounted by the composer owner. Opening the panel never issues an AI call.
export function ComposerUsage({ agentId, modelId }: { agentId: string; modelId?: string }) {
  const { settings } = useSettings();
  const quota = useApp((s) => s.agents.get(agentId)?.quota) ?? { kind: "unknown" as const };
  const [open, setOpen] = useState<"limits" | "year">();
  const close = () => setOpen(undefined);
  // The status bar always shows the quota. Here it only appears when the next
  // message may not fit, so look at the window that runs out first.
  const left = settings.quotaDisplay === "left";
  const tightest = meters(poolsFor(quota, modelId), settings.quotaDisplay)
    .filter((m) => m.low)
    .sort((a, b) => ((a.percent ?? 0) - (b.percent ?? 0)) * (left ? 1 : -1))[0];
  if (!tightest && !open) return null;
  return (
    <>
      <button
        type="button"
        className="pl n t12 k2 oc-quota"
        title={text.limits}
        aria-label={`${text.limits} ${tightest?.value ?? ""}`}
        onClick={() => setOpen("limits")}
      >
        {text.quota}
        {tightest && (left ? text.remaining(tightest.value) : text.used(tightest.value))}
      </button>
      {open === "limits" && (
        <Sheet label={text.limits} width={456} onClose={close}>
          <div className="usage-quotas">
            <QuotaCard id={agentId} modelId={modelId} quota={quota} />
          </div>
          <div className="bs">
            <Button onClick={() => setOpen("year")}>{text.review}</Button>
            <Button kind="primary" onClick={close}>
              {text.close}
            </Button>
          </div>
        </Sheet>
      )}
      {open === "year" && <YearReview onClose={close} />}
    </>
  );
}
