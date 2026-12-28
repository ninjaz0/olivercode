import type { HealthReading, Pressure } from "@olivercode/contracts";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { bytes } from "../catalog.ts";

export const warning: Record<Pressure, string> = {
  disk: "磁盘空间快用完了",
  memory: "内存快用完了",
  cpu: "处理器很忙",
  io: "磁盘响应较慢",
};
export const space = (n?: number) => (n === undefined ? "—" : bytes(n));
export function summary(r: HealthReading) {
  return [
    `可用内存 ${space(r.available)}`,
    `磁盘剩余 ${space(r.free)}`,
    `处理器 ${r.cpu === undefined ? "待复查" : `${r.cpu}%`}`,
    `磁盘响应 ${r.ioMs === undefined ? "—" : `${r.ioMs} 毫秒`}`,
  ].join(" · ");
}
type Battery = EventTarget & { level: number };
const ActivitySheet = lazy(() => import("./Memory.tsx"));
export function HealthNotices() {
  const [open, setOpen] = useState(false);
  const { health, shell } = useClient();
  const {
    settings: {
      health: { alerts, mutedUntil, pauseLow, preset },
    },
  } = useSettings();
  const toast = useToast();
  const last = useRef(0);
  useEffect(
    () =>
      shell.subscribe((event) => {
        if (event.type === "spelling_unavailable") toast("没能下载英语词典，已关闭拼写建议。");
      }),
    [shell, toast],
  );
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> };
    if (!nav.getBattery || !pauseLow || preset === "off") return;
    let stopped = false;
    let battery: Battery | undefined;
    function report() {
      if (!stopped && battery)
        void health.battery({ level: Math.round(battery.level * 100) }).catch(() => {});
    }
    void nav
      .getBattery()
      .then((b) => {
        if (stopped) return;
        battery = b;
        b.addEventListener("levelchange", report);
        report();
      })
      .catch(() => {});
    return () => {
      stopped = true;
      battery?.removeEventListener("levelchange", report);
    };
  }, [health, pauseLow, preset]);
  useEffect(
    () =>
      health.subscribe(({ state }) => {
        const first = state.reading?.warnings[0];
        const now = Date.now();
        if (
          !first ||
          state.paused ||
          !alerts ||
          now < mutedUntil ||
          now - last.current < 15 * 60_000
        )
          return;
        last.current = now;
        toast({
          text:
            first === "memory"
              ? `内存只剩 ${space(state.reading?.available)}，看看哪些任务和检查占得多`
              : warning[first],
          action: { label: "查看占用", run: () => setOpen(true) },
        });
      }),
    [health, alerts, mutedUntil, toast],
  );
  return open ? (
    <Suspense fallback={null}>
      <ActivitySheet onClose={() => setOpen(false)} />
    </Suspense>
  ) : null;
}
