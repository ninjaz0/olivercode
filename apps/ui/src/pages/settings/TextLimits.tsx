import { type AppSettings, maxTextCalls, TextPurpose, textDay } from "@olivercode/contracts";
import { useCallback, useEffect } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { shared, words as w } from "./text.ts";
import { usePreferences, useRead } from "./useAction.ts";

export function TextLimits() {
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
  const limits = settings.textLimits;
  return (
    <>
      <div className="sr">
        <span>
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
        return (
          <label className="sr" key={purpose}>
            <span>
              {name}
              <small>
                {result
                  ? w.usedToday(result[purpose] ?? 0)
                  : result === null
                    ? w.usageFailed
                    : shared.loading}
              </small>
            </span>
            <span className="v">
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
            </span>
          </label>
        );
      })}
    </>
  );
}
