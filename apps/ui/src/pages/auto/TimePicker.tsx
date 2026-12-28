import { type Cadence, upcomingTimes } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Segmented } from "../../kit/basic.tsx";
import { options } from "../tools/common.tsx";
import { dateLabel, type TimeFields } from "./model.ts";
import { kindNames, text, weekdays } from "./text.ts";

export function TimePicker({
  value,
  change,
  cadence,
  now,
  clock,
}: {
  value: TimeFields;
  change: (patch: Partial<TimeFields>) => void;
  cadence: Cadence | string;
  now: number;
  clock: Intl.DateTimeFormat;
}) {
  const { schedules } = useClient();
  const [preview, setPreview] = useState<{ cadence: Cadence; times: number[] }>();
  useEffect(() => {
    if (typeof cadence === "string") return;
    let live = true;
    void schedules.preview({ cadence }).then(
      ({ times }) => {
        if (live) setPreview({ cadence, times });
      },
      () => {
        /* The same local calculation is available while reconnecting. */
      },
    );
    return () => {
      live = false;
    };
  }, [schedules, cadence]);
  const times =
    typeof cadence === "string"
      ? []
      : preview?.cadence === cadence
        ? preview.times
        : upcomingTimes(cadence, now);
  const { kind, days } = value;
  return (
    <>
      <div className="sr">
        {text.when}
        <div className="v">
          <Segmented
            size="sm"
            label={text.when}
            value={kind}
            options={options(kindNames)}
            onChange={(kind) => change({ kind })}
          />
        </div>
      </div>
      {kind === "weekly" && (
        <div className="sr">
          {text.days}
          <div className="v">
            <fieldset className="seg sm" aria-label={text.days}>
              {weekdays.map((name, index) => {
                const day = index + 1;
                const selected = days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={selected}
                    aria-label={text.week(day)}
                    onClick={() =>
                      change({
                        days: selected ? days.filter((d) => d !== day) : [...days, day].sort(),
                      })
                    }
                  >
                    {name}
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>
      )}
      <div className="sr">
        {text.time}
        <div className="v n">
          {kind === "monthly" && (
            <>
              <input
                className="fld sm auto-number"
                aria-label={text.monthDay}
                type="number"
                min={1}
                max={31}
                value={value.day}
                onChange={(e) => change({ day: e.target.value })}
              />
              {text.day}
            </>
          )}
          {kind === "once" && (
            <input
              className="fld sm auto-date"
              type="date"
              aria-label={text.date}
              value={value.date}
              onChange={(e) => change({ date: e.target.value })}
            />
          )}
          {kind === "every" ? (
            <>
              {kindNames.every}
              <input
                className="fld sm auto-time"
                type="number"
                min={5}
                max={10080}
                aria-label={text.minutes}
                value={value.minutes}
                onChange={(e) => change({ minutes: e.target.value })}
              />
              {text.minute}
            </>
          ) : (
            <input
              className="fld sm n auto-time"
              type="time"
              value={value.time}
              aria-label={text.time}
              onChange={(e) => change({ time: e.target.value })}
            />
          )}
        </div>
      </div>
      <div className="sr auto-preview t12 k2" role="status" aria-live="polite">
        {text.soon}
        <div className="v n">
          {typeof cadence === "string" ? (
            <span className="rd">{cadence}</span>
          ) : (
            times.map((at) => (
              <time key={at} dateTime={new Date(at).toISOString()}>
                {dateLabel(at, now, clock, "short")}
              </time>
            ))
          )}
        </div>
      </div>
    </>
  );
}
