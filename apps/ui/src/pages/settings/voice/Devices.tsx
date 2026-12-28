import { useEffect, useState } from "react";
import { useRecording } from "../../../composer/Voice.tsx";
import { usePreview } from "../../../composer/VoiceAudio.ts";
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
  const backups = voice.backupMicrophones;
  const choices = options.filter(
    (o) => o.value && o.value !== voice.microphone && !backups.includes(o.value),
  );
  function save(backupMicrophones: string[]) {
    void change({ backupMicrophones });
  }
  return (
    <div className="voice-devices">
      <Select
        label={w.device}
        value={label ?? (inputs ? w.unavailable : shared.loading)}
        options={options}
        onChange={(id) =>
          void change({
            microphone: id || undefined,
            backupMicrophones: backups.filter((v) => v !== id),
          })
        }
      />
      {backups.map((v, i) => (
        <div key={v} className="f">
          <span>
            {i + 2}. {options.find((o) => o.value === v)?.label ?? w.unavailable}
          </span>
          {i > 0 && (
            <Button
              size="sm"
              onClick={() => {
                const next = backups.filter((x) => x !== v);
                next.splice(i - 1, 0, v);
                save(next);
              }}
            >
              {w.earlier}
            </Button>
          )}
          <Button size="sm" onClick={() => save(backups.filter((x) => x !== v))}>
            {w.remove}
          </Button>
        </div>
      ))}
      {choices.length > 0 && backups.length < 8 && (
        <Select
          label={w.alternate}
          value={w.nextDevice}
          options={choices}
          onChange={(id) => save([...backups, id])}
        />
      )}
    </div>
  );
}

export function Trial({ ready, enabled }: { ready: boolean; enabled: boolean }) {
  const [result, setResult] = useState("");
  const [frames, preview] = useState<ArrayBuffer[]>([]);
  const { playing, play, stop } = usePreview();
  const { start, bar, active } = useRecording({ onText: setResult, preview, trial: true });
  function begin(meterOnly: boolean) {
    stop();
    preview([]);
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
            <small>{enabled ? w.testHint : details.disabled}</small>
          </span>
          <span className="v">
            {enabled && frames.length > 0 && (
              <Button size="sm" onClick={() => void play(() => frames)}>
                {playing ? w.stop : w.replay}
              </Button>
            )}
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
