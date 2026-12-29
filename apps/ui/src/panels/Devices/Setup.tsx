import type { DeviceCheck } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Icon, Segmented } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { d, sites } from "./text.ts";
import "./style.css";

export function Setup({
  check,
  retry,
  connect,
}: {
  check: DeviceCheck;
  retry: () => void;
  connect?: () => void;
}) {
  const { shell } = useClient();
  const toast = useToast();
  const [platform, select] = useState<"android" | "ios">(
    check.mac && check.xcode && !check.adb ? "ios" : "android",
  );
  const avd = check.devices.some((t) => t.platform === "android" && !t.physical);
  const missing = !check.adb || !check.emulator || !avd;
  const open = (url: string) => void shell.openUrl({ url }).catch(() => toast(d.unavailable));
  return (
    <div className="device-setup t12">
      <div className="f">
        <b>{d.prepare}</b>
        <span className="sp" />
        {connect && check.adb && (
          <Button size="sm" kind="outline" onClick={connect}>
            {d.connect}
          </Button>
        )}
      </div>
      <Segmented
        label={d.pick}
        value={platform}
        onChange={select}
        options={[
          { value: "android", label: d.android },
          { value: "ios", label: d.ios },
        ]}
      />
      {platform === "android" ? (
        <>
          <dl>
            <dt>Platform-Tools</dt>
            <dd>{check.adb ?? d.none}</dd>
            <dt>Emulator</dt>
            <dd>{check.emulator ?? d.none}</dd>
            <dt>{d.tools}</dt>
            <dd>{check.tools ? d.installed : d.optional}</dd>
            <dt>{d.virtual}</dt>
            <dd>{d.acceleration[check.acceleration]}</dd>
          </dl>
          {check.problems.some((p) => p === "adb" || p === "emulator") && <p>{d.broken}</p>}
          {check.acceleration === "missing" && <p>{d.accelHelp}</p>}
          {missing ? (
            <>
              <strong>
                {!check.adb ? d.missingAdb : !check.emulator ? d.missingEmulator : d.missingAvd}
              </strong>
              <ol>
                {!check.adb && !check.emulator && <li>{d.install}</li>}
                {(!check.adb || !check.emulator) && <li>{d.choose}</li>}
                {!avd && <li>{d.avd}</li>}
                <li>{d.help}</li>
              </ol>
              <p className="k2">{d.storage}</p>
            </>
          ) : (
            <span className="f">
              <Icon name="check" size="s" />
              {d.ready}
            </span>
          )}
          <div className="k2">
            {d.sdk}
            <div className="m">{check.sdk}</div>
          </div>
          {missing && (
            <Button
              size="sm"
              onClick={() => open(!check.adb && !check.emulator ? sites.studio : sites.guide)}
            >
              {!check.adb && !check.emulator ? d.studio : d.guide}
              <Icon name="ext" size="s" />
            </Button>
          )}
        </>
      ) : !check.mac ? (
        <p>{d.noMac}</p>
      ) : (
        <>
          <dl>
            <dt>Xcode</dt>
            <dd>{check.xcode ?? d.none}</dd>
            <dt>{d.runtime}</dt>
            <dd>{check.runtimes.join("、") || d.none}</dd>
          </dl>
          {check.problems.includes("xcode") && <p>{d.appleBroken}</p>}
          {check.devices.some((t) => t.platform === "ios") ? (
            <span className="f">
              <Icon name="check" size="s" />
              {d.ready}
            </span>
          ) : (
            <>
              <ol>
                {!check.xcode && !check.problems.includes("xcode") && <li>{d.installApple}</li>}
                {!check.runtimes.length && <li>{d.appleGuide}</li>}
                <li>{d.appleNew}</li>
                <li>{d.help}</li>
              </ol>
              <Button size="sm" onClick={() => open(check.xcode ? sites.appleGuide : sites.apple)}>
                {check.xcode ? d.appleTools : d.apple}
                <Icon name="ext" size="s" />
              </Button>
            </>
          )}
        </>
      )}
      <Button size="sm" kind="primary" onClick={retry}>
        {d.refresh}
      </Button>
    </div>
  );
}
