import type { UsageFilter, UsageModel, UsageReport } from "@olivercode/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Avatar, agentIcon, agentName } from "../../app/shared.tsx";
import { useApp } from "../../app/store.ts";
import { Button, Empty, Icon, Meter, Segmented, Spinner } from "../../kit/basic.tsx";
import { hasLayer } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { Prices, Sources } from "./Balances.tsx";
import { ModelPicker, QuotaCard, YearReview } from "./Extra.tsx";

export { ComposerUsage } from "./Extra.tsx";

import { Chart } from "./Chart.tsx";
import {
  cacheHit,
  format,
  metric,
  percent,
  queryFor,
  type Range,
  ranges,
  type UsageQuery,
} from "./series.ts";
import { text } from "./text.ts";
import "./usage.css";

const tabs = (["cost", "tokens", "quota"] as const).map((value) => ({ value, label: text[value] }));
const periods = ranges.map((value) => ({
  value,
  label: value === 1 ? text.hours : text.days(value),
}));

function Quotas() {
  const agents = useApp((s) => s.agents);
  if (!agents.size) return <Empty>{text.unknownQuota}</Empty>;
  return (
    <div className="usage-quotas">
      {Array.from(agents, ([id, { quota }]) => (
        <QuotaCard key={id} id={id} quota={quota} checks />
      ))}
    </div>
  );
}

function Summary({
  report,
  range,
  tokens,
}: {
  report: UsageReport;
  range: Range;
  tokens: boolean;
}) {
  const { total, completedTasks, cacheSaved, prices } = report;
  const n = metric(total, tokens, prices.cnyPerUsd);
  const saved = cacheSaved === undefined ? undefined : cacheSaved * prices.cnyPerUsd;
  const stats = [
    [text.total, format(n, tokens)],
    [text.average, format(n === undefined ? undefined : n / range, tokens)],
    [tokens ? text.hit : text.saved, tokens ? cacheHit(total) : format(saved, false)],
    [text.completed, String(completedTasks)],
  ];
  return (
    <div className="stt">
      {stats.map(([key, value]) => (
        <div key={key}>
          <span className="k2">{key}</span>
          <b className="n">{value}</b>
        </div>
      ))}
    </div>
  );
}

function Models({ report, tokens }: { report: UsageReport; tokens: boolean }) {
  const rate = report.prices.cnyPerUsd;
  const total = metric(report.total, tokens, rate);
  const models = report.models
    .map((m) => ({ ...m, value: metric(m.amount, tokens, rate) }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  return (
    <div className="gp usage-models">
      <table className="tb">
        <thead>
          <tr>
            <th>{text.model}</th>
            <th>{tokens ? text.tokens : text.cost}</th>
            <th>{text.share}</th>
            <th>{text.hit}</th>
          </tr>
        </thead>
        <tbody>
          {models.map(({ agentId, name, modelId, amount, value }) => {
            const label = name ?? (modelId && modelId !== "unknown" ? modelId : text.unknownModel);
            const ai = agentId === "unknown" ? text.unknownAgent : agentName(agentId);
            return (
              <tr key={JSON.stringify([agentId, modelId])}>
                <td aria-label={`${ai} · ${label}`}>
                  <span className="f" title={`${ai} · ${label}`}>
                    <Avatar icon={agentIcon(agentId)} label={ai} />
                    <b className="el">{label}</b>
                  </span>
                </td>
                <td className="n" title={format(value, tokens, true)}>
                  {format(value, tokens)}
                </td>
                <td>
                  {total && value !== undefined ? (
                    <span className="f n">
                      <Meter width={90} percent={(value / total) * 100} />
                      {percent(value, total)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="n">{cacheHit(amount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type Data = { query: UsageQuery; report: UsageReport };
function Report({
  data,
  range,
  tokens,
  extend,
}: {
  data: Data;
  range: Range;
  tokens: boolean;
  extend: () => void;
}) {
  const { query, report } = data;
  const { total, unpriced, unknownTurns, prices } = report;
  if (!report.models.length && !unknownTurns) {
    if (report.since === undefined)
      return (
        <Empty>
          <b>{text.first}</b>
          <div>{text.firstHint}</div>
        </Empty>
      );
    return (
      <Empty>
        {text.empty}{" "}
        {range !== 90 && (
          <Button size="sm" onClick={extend}>
            {text.longer}
          </Button>
        )}
      </Empty>
    );
  }
  return (
    <>
      {(unpriced || unknownTurns > 0) && (
        <div className="f am usage-note" role="status">
          <Icon name="info" size="s" />
          <b>{text.partial}</b>
          {[unpriced && text.unpriced, unknownTurns > 0 && text.missing(unknownTurns)]
            .filter(Boolean)
            .join("，")}
        </div>
      )}
      {report.models.length ? (
        <>
          <Summary report={report} range={range} tokens={tokens} />
          {(tokens || total.cost !== undefined) && (
            <Chart report={report} query={query} range={range} tokens={tokens} />
          )}
          <Models report={report} tokens={tokens} />
        </>
      ) : (
        <Empty>{text.unreported}</Empty>
      )}
      <div className="k3 t12 usage-explain">
        {tokens && (
          <div>
            {text.tokenHint}{" "}
            {!total.incomplete &&
              report.models.length > 0 &&
              text.breakdown(
                format(total.input, true),
                format(total.output, true),
                format(total.cached, true),
              )}
          </div>
        )}
        <div title={text.rate(prices.asOf, prices.cnyPerUsd, prices.exchangeDate)}>
          {text.disclaimer}
          {!tokens && report.estimated && `。${text.estimate}`}
        </div>
      </div>
    </>
  );
}

function History({
  range,
  tokens,
  extend,
  filter,
}: {
  filter: UsageFilter;
  range: Range;
  tokens: boolean;
  extend: () => void;
}) {
  const { engine, usage } = useClient();
  const [data, setData] = useState<Data>();
  const [failed, setFailed] = useState(false);
  const retry = useRef<() => void>(undefined);
  useEffect(() => {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      const current = ++generation;
      const query = { ...queryFor(range), filter };
      try {
        const report = await engine.request(query);
        if (current !== generation) return;
        if (report.type !== "usage") throw new Error("invalid_usage");
        setData({ report, query });
        setFailed(false);
      } catch {
        if (current === generation) setFailed(true);
      }
    }
    function schedule() {
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 250);
    }
    const off = engine.subscribe((e) => {
      if (e.type === "turn" && e.turn.endedAt !== undefined) schedule();
    });
    const updated = usage.subscribe(schedule);
    retry.current = refresh;
    // A mount immediately torn down by StrictMode shouldn't issue a second database query.
    queueMicrotask(() => {
      if (!generation) void refresh();
    });
    const clock = setInterval(refresh, 60000);
    window.addEventListener("focus", schedule);
    return () => {
      generation++;
      off();
      updated();
      clearTimeout(timer);
      clearInterval(clock);
      window.removeEventListener("focus", schedule);
    };
  }, [engine, range, filter, usage]);
  if (failed)
    return (
      <Empty>
        <span role="alert">{text.error}</span>{" "}
        <Button
          size="sm"
          onClick={() => {
            setFailed(false);
            setData(undefined);
            retry.current?.();
          }}
        >
          {text.retry}
        </Button>
      </Empty>
    );
  if (!data)
    return (
      <Empty>
        <span role="status">
          <Spinner /> {text.loading}
        </span>
      </Empty>
    );
  return <Report data={data} range={range} tokens={tokens} extend={extend} />;
}

export default function UsagePage() {
  const keys = useKeys();
  const route = useRoute();
  const {
    settings: {
      usage: { excludedAgents, pricing },
    },
  } = useSettings();
  const [models, select] = useState<UsageModel[]>();
  const [picker, setPicker] = useState(false);
  const [year, setYear] = useState(() => route.page === "usage" && !!route.review);
  const filter = useMemo(() => ({ models, excludedAgents }), [models, excludedAgents]);
  const tab = route.page === "usage" ? (route.tab ?? "cost") : "cost";
  const [range, setRange] = useState<Range>(tab === "tokens" ? 30 : 14);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        hasLayer() ||
        e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable]"))
      )
        return;
      const next = (["cost", "tokens", "quota"] as const).find((v) => keys.match(e, v));
      const period = ranges.find((n) => keys.match(e, `period${n}`));
      if (next) go({ page: "usage", tab: next });
      else if (period && tab !== "quota") setRange(period);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [keys, tab]);
  return (
    <main className="mid pn usage-page" aria-label={text.page}>
      <div className="ph">
        <Segmented
          size="sm"
          label={text.tabs}
          options={tabs}
          value={tab}
          onChange={(tab) => go({ page: "usage", tab })}
        />
        <Button size="sm" onClick={() => setYear(true)}>
          {text.review}
        </Button>
        <span className="sp" />
        {tab === "cost" && <Prices />}
        {tab !== "quota" && (
          <Button size="sm" onClick={() => setPicker(true)}>
            {models ? text.selected(models.length) : text.allModels}
          </Button>
        )}
        {tab !== "quota" && (
          <Segmented
            size="sm"
            label={text.period}
            options={periods}
            value={range}
            onChange={setRange}
          />
        )}
      </div>
      <div className="pb" key={tab === "quota" ? "quota" : range}>
        {tab === "quota" ? (
          <>
            <Sources />
            <Quotas />
          </>
        ) : (
          <History
            key={JSON.stringify([filter, pricing])}
            filter={filter}
            range={range}
            tokens={tab === "tokens"}
            extend={() => setRange(90)}
          />
        )}
      </div>
      {picker && (
        <ModelPicker
          filter={filter}
          save={(value) => {
            select(value);
            setPicker(false);
          }}
          onClose={() => setPicker(false)}
        />
      )}
      {year && <YearReview onClose={() => setYear(false)} />}
    </main>
  );
}
