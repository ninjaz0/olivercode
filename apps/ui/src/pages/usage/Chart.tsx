import type { UsageReport } from "@olivercode/contracts";
import { useState } from "react";
import { agentName } from "../../app/agents.ts";
import {
  axisValue,
  chartData,
  color,
  format,
  type Range,
  scale,
  type UsageQuery,
} from "./series.ts";
import { text } from "./text.ts";

type Point = ReturnType<typeof chartData>[number];

function lines(row: Point, tokens: boolean) {
  const values = Array.from(
    row.values,
    ([id, v]) =>
      `${id === "unknown" ? text.unknownAgent : agentName(id)} ${format(v, tokens, true)}`,
  );
  if (values.length > 1 && row.total > 0)
    values.unshift(`${text.total} ${format(row.total, tokens, true)}`);
  if (row.unknown) values.push(text.missing(row.unknown));
  if (!values.length) values.push(text.noRecords);
  return values;
}

export function Chart({
  report,
  query,
  range,
  tokens,
}: {
  report: UsageReport;
  query: UsageQuery;
  range: Range;
  tokens: boolean;
}) {
  const [focus, setFocus] = useState<number>();
  const [hover, setHover] = useState<number>();
  const [current, setCurrent] = useState(0);
  const rows = chartData(report, query, range, tokens);
  const { top, ticks } = scale(Math.max(...rows.map((r) => r.total)), tokens);
  const labels = [0, 1, 2].map((key) => ({ key, names: new Set<string>() }));
  for (const row of rows)
    for (const [id, v] of row.values)
      if (v !== undefined)
        labels[color(id)]?.names.add(id === "unknown" ? text.unknownAgent : agentName(id));
  const heading = text.per(range, tokens);
  const index = hover ?? focus;
  const active = index === undefined ? undefined : rows[index];
  return (
    <section className="gp usage-chart" aria-label={heading}>
      <div className="f usage-legend">
        <b>{heading}</b>
        <span className="sp" />
        {labels.map(
          ({ names, key }) =>
            names.size > 0 && (
              <span key={key} className="f t12 k2">
                <i className={`sw0 s${key}`} />
                <span className="el">{names.size > 1 ? text.others : Array.from(names)[0]}</span>
              </span>
            ),
        )}
      </div>
      <div className="cht">
        <div className="gr0" aria-hidden="true">
          {ticks.map((tick) => (
            <i key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
              <u className="n">{axisValue(tick, tokens)}</u>
            </i>
          ))}
        </div>
        <fieldset className="cols" aria-label={text.chart} onMouseLeave={() => setHover(undefined)}>
          {rows.map((row, i) => (
            <button
              type="button"
              key={row.at}
              className="cb0"
              aria-label={[row.label, ...lines(row, tokens)].join("，")}
              tabIndex={i === Math.min(current, rows.length - 1) ? 0 : -1}
              onMouseEnter={() => setHover(i)}
              onFocus={() => {
                setFocus(i);
                setCurrent(i);
              }}
              onBlur={() => setFocus(undefined)}
              onClick={() => setFocus(i)}
              onKeyDown={(e) => {
                const next =
                  e.key === "ArrowRight"
                    ? i + 1
                    : e.key === "ArrowLeft"
                      ? i - 1
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? rows.length - 1
                          : undefined;
                if (e.key === "Escape") {
                  setHover(undefined);
                  setFocus(undefined);
                }
                if (next === undefined) return;
                e.preventDefault();
                setHover(undefined);
                const sibling = e.currentTarget.parentElement?.children[next];
                if (sibling instanceof HTMLButtonElement) sibling.focus();
              }}
            >
              <span className="stk" aria-hidden="true">
                {([2, 1, 0] as const).map((k) => {
                  const v = row.segments[k];
                  return v !== undefined && v > 0 ? (
                    <b key={k} className={`s${k}`} style={{ height: `${(v / top) * 100}%` }} />
                  ) : null;
                })}
              </span>
              <span className="k3 n" aria-hidden="true">
                {rows.length <= 14 || i % (rows.length > 24 ? 5 : 4) === 0 ? row.axis : ""}
              </span>
            </button>
          ))}
          {active && index !== undefined && (
            <div
              className="usage-tip n"
              aria-hidden="true"
              style={{
                left:
                  index < rows.length / 2
                    ? `calc(${((index + 1) / rows.length) * 100}% + 6px)`
                    : `calc(${(index / rows.length) * 100}% - 222px)`,
              }}
            >
              <b>{active.label}</b>
              <div>{lines(active, tokens).join("\n")}</div>
            </div>
          )}
        </fieldset>
      </div>
    </section>
  );
}
