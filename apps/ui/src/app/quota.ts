import type { AppSettings, Quota } from "@olivercode/contracts";
import { text } from "./text.ts";

export function meters(quota: Quota, display: AppSettings["quotaDisplay"]) {
  if (quota.kind === "unknown") return [];
  return quota.pools.flatMap((pool) =>
    pool.meters.map((meter, i) => {
      const used = meter.usedPercent;
      const percent =
        used == null
          ? undefined
          : Math.min(100, Math.max(0, Math.round(display === "left" ? 100 - used : used)));
      const amount = display === "left" ? meter.remaining : meter.used;
      const value =
        percent !== undefined
          ? `${percent}%`
          : amount == null
            ? text.unknown
            : `${amount}${meter.unit ?? ""}`;
      const title = meter.label || meter.window || pool.label || text.quotaWindow(i + 1);
      return {
        title,
        percent,
        value,
        low: used != null && used > 70,
        reset: meter.resetsAt,
        key: JSON.stringify([pool.poolId, meter.meterId]),
      };
    }),
  );
}
