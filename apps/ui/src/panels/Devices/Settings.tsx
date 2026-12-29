import type { DeviceCheck, DeviceSettings } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { choice, group, item, toggle } from "../../pages/settings/Controls.tsx";
import type { usePreferences } from "../../pages/settings/useAction.ts";
import { Setup } from "./Setup.tsx";
import { d } from "./text.ts";

function Diagnostics({ guided }: { guided: boolean }) {
  const { shell } = useClient();
  const toast = useToast();
  const [result, set] = useState<DeviceCheck>();
  const [busy, wait] = useState(false);
  async function check() {
    wait(true);
    try {
      set(await shell.deviceCheck({}));
    } catch {
      toast(d.fail);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="sr">
        <span>
          {d.source}
          {guided && <small>{d.ready}</small>}
        </span>
        <span className="v">
          <Button size="sm" disabled={busy} onClick={() => void check()}>
            {busy ? <Spinner /> : d.check}
          </Button>
        </span>
      </div>
      {result && (
        <Sheet label={d.prepare} width={440} onClose={() => set(undefined)}>
          <Setup check={result} retry={() => void check()} />
          <div className="bs">
            <Button onClick={() => set(undefined)}>{d.cancel}</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
export function deviceGroups({ settings, save }: ReturnType<typeof usePreferences>) {
  const prefs = settings.devices;
  const set = (change: Partial<DeviceSettings>) => void save({ devices: { ...prefs, ...change } });
  return [
    group(
      "",
      toggle(d.enabled, prefs.enabled, (enabled) => set({ enabled })),
      toggle(d.enableAgent, prefs.agent, (agent) => set({ agent }), d.agentHint),
    ),
    group(
      d.prepare,
      item(
        d.source,
        <Diagnostics guided={prefs.guided} />,
        d.check,
        d.virtual,
        "Android Studio SDK adb Platform-Tools Xcode iOS 安卓 苹果 模拟器 设备来源",
      ),
      choice<DeviceSettings["gpu"]>(
        d.gpu,
        prefs.gpu,
        [
          ["auto", d.auto],
          ["host", d.host],
          ["software", d.software],
        ],
        (gpu) => set({ gpu }),
        d.gpuHint,
      ),
    ),
  ];
}
