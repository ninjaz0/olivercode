import { useEffect, useState } from "react";
import { useRecording } from "../../../composer/Voice.tsx";
import { Button } from "../../../kit/basic.tsx";
import { Select } from "../Controls.tsx";
import { shared } from "../text.ts";
import { details, voiceText as w } from "./text.ts";
import type { Change, Voice } from "./Words.tsx";

export function Devices({ voice, change }: { voice: Voice; change: Change }) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[] | null>();
  const [attempt, setAttempt] = useState(0);
  const media = window.olivercode ? navigator.mediaDevices : undefined;
  useEffect(() => {
    if (!media) return;
    let revision = attempt;
    const refresh = async () => {
      const id = ++revision;
      const devices = await media.enumerateDevices().catch(() => null);
      if (id === revision)
        setInputs(
          devices?.filter(
            (v) => v.kind === "audioinput" && v.deviceId && v.deviceId !== "default",
          ) ?? null,
        );
    };
    void refresh();
    media.addEventListener("devicechange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      revision++;
      media.removeEventListener("devicechange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [media, attempt]);
  if (inputs === null)
    return (
      <>
        {w.devicesFailed}
        <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
          {shared.retry}
        </Button>
      </>
    );
  const options = [{ label: w.defaultDevice, value: "" }];
  for (const device of inputs ?? []) {
    let label = device.label || w.deviceNumber(options.length);
    if (options.some((o) => o.label === label)) label = details.device(label, options.length);
    options.push({ label, value: device.deviceId });
  }
  if (!media && !window.olivercode) options.push({ label: w.deviceNumber(1), value: "demo-1" });
  const label = options.find((o) => o.value === (voice.microphone ?? ""))?.label;
  return (
    <Select
      label={w.device}
      value={label ?? (inputs ? w.unavailable : shared.loading)}
      options={options}
      onChange={(id) => void change({ microphone: id || undefined })}
    />
  );
}

export function Trial({ ready, enabled }: { ready: boolean; enabled: boolean }) {
  const [result, setResult] = useState("");
  const { start, bar, active } = useRecording({ onText: setResult });
  function begin(meterOnly: boolean) {
    setResult("");
    start(meterOnly);
  }
  return (
    <div className="sr voice-test">
      {active ? (
        bar
      ) : (
        <div className="f">
          <span>
            {w.test}
            {!enabled && <small>{details.disabled}</small>}
          </span>
          <span className="v">
            <Button size="sm" disabled={!enabled} onClick={() => begin(true)}>
              {w.testMic}
            </Button>
            <Button
              size="sm"
              disabled={!enabled || !ready}
              title={ready ? undefined : details.testHint}
              onClick={() => begin(false)}
            >
              {w.testSpeech}
            </Button>
          </span>
        </div>
      )}
      {result && <output>{result}</output>}
    </div>
  );
}
