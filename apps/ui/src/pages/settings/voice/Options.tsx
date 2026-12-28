import {
  type AppSettings,
  type SpeechProvider,
  type TextModel,
  voiceProviders,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useApp } from "../../../app/store.ts";
import { ClipActions } from "../../../composer/VoiceClips.tsx";
import { Button } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { audioCache } from "../../task/ReadAloudCache.ts";
import { Select } from "../Controls.tsx";
import { shared } from "../text.ts";
import { type usePreferences, useRead } from "../useAction.ts";
import { voiceText as w } from "./text.ts";
import type { Change, Voice } from "./Words.tsx";

export function Credentials({ provider }: { provider: SpeechProvider }) {
  const { speech } = useClient(),
    toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<boolean>(),
    [busy, setBusy] = useState(false);
  const service = voiceProviders[provider];
  useEffect(() => {
    let valid = true;
    void speech
      .keyStatus({ provider })
      .then((r) => {
        if (valid) setSaved(r.saved);
      })
      .catch(() => {
        if (valid) setSaved(false);
      });
    return () => {
      valid = false;
    };
  }, [speech, provider]);
  async function update(remove = false) {
    const field = input.current;
    if (!field || busy) return;
    const secret = field.value.trim();
    field.value = "";
    if (!remove && !secret) return;
    setBusy(true);
    try {
      if (remove) await speech.deleteKey({ provider });
      else await speech.setKey({ provider, secret });
      audioCache.clear();
      setSaved(!remove);
    } catch (e) {
      toast(e instanceof Error && e.message === "simulation_only" ? w.simulation_only : w.keyError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="sr voice-panel"
      onSubmit={(event) => {
        event.preventDefault();
        void update();
      }}
    >
      <div className="f">
        <span>
          {service.name} · {w.key}
        </span>
        <span className="v k2" role="status">
          {saved === undefined
            ? shared.loading
            : saved
              ? window.olivercode
                ? w.saved
                : w.simulated
              : w.notSet}
        </span>
      </div>
      <small>{window.olivercode ? w.keyHint : w.testKey}</small>
      <div className="f">
        <input
          ref={input}
          className="fld"
          type="password"
          autoComplete="new-password"
          maxLength={4096}
          aria-label={`${service.name} ${w.key}`}
          placeholder={saved ? w.replace : w.key}
          disabled={busy}
          spellCheck={false}
        />
        <Button size="sm" disabled={busy} onClick={() => void update()}>
          {w.save}
        </Button>
        {saved && (
          <Button size="sm" disabled={busy} onClick={() => void update(true)}>
            {w.clear}
          </Button>
        )}
      </div>
    </form>
  );
}
type Preferences = ReturnType<typeof usePreferences>;
export function Cleanup({
  settings,
  save,
  change,
}: {
  settings: AppSettings;
  save: Preferences["save"];
  change: Change;
}) {
  const agents = useApp((s) => s.agents);
  const voice = settings.voice;
  const current = settings.textModels.speech ?? { mode: "off" };
  const models: { label: string; value: TextModel }[] = [
    { label: w.offModel, value: { mode: "off" } },
    { label: w.cheap, value: { mode: "cheap" } },
  ];
  for (const { status } of agents.values()) {
    if (
      !status.capabilities.textOnly ||
      status.installed === false ||
      status.login === "unauthenticated"
    )
      continue;
    for (const m of status.models)
      models.push({
        label: `${status.name || status.agentId} · ${m.name}`,
        value: { mode: "model", agentId: status.agentId, modelId: m.id },
      });
  }
  const active = models.find(
    ({ value }) =>
      value.mode === current.mode &&
      (value.mode !== "model" ||
        (current.mode === "model" &&
          value.agentId === current.agentId &&
          value.modelId === current.modelId)),
  );
  return (
    <div className="sr voice-panel">
      <div className="f">
        <span>{w.organizeModel}</span>
        <span className="v">
          <Select
            label={w.organizeModel}
            value={active?.label ?? w.unavailableModel}
            options={models}
            onChange={(speech) => void save({ textModels: { ...settings.textModels, speech } })}
          />
        </span>
      </div>
      <small>
        {models.length === 2 && current.mode !== "off" ? w.unavailableModel : w.formatHint}
      </small>
      {current.mode !== "off" && (
        <Instructions
          key={JSON.stringify([voice.correction, voice.instructions])}
          voice={voice}
          change={change}
        />
      )}
    </div>
  );
}
function Instructions({ voice, change }: { voice: Voice; change: Change }) {
  const [correction, setCorrection] = useState(voice.correction),
    [instructions, setInstructions] = useState(voice.instructions);
  return (
    <>
      <label className="f">
        {w.correction}
        <input
          className="fld"
          value={correction}
          maxLength={32}
          onChange={(e) => setCorrection(e.target.value)}
        />
      </label>
      <label>
        {w.instruction}
        <textarea
          className="fld"
          rows={3}
          maxLength={600}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder={w.guide}
        />
      </label>
      <div>
        <Button
          size="sm"
          disabled={voice.correction === correction && voice.instructions === instructions}
          onClick={() => void change({ correction, instructions })}
        >
          {w.save}
        </Button>
      </div>
    </>
  );
}
export function Clips() {
  const { speech } = useClient();
  const { result, retry } = useRead(useCallback(() => speech.recordings({}), [speech]));
  return (
    <div className="sr voice-panel">
      <span>{w.clips}</span>
      {result === undefined ? (
        <small>{shared.loading}</small>
      ) : result === null ? (
        <Button size="sm" onClick={retry}>
          {shared.retry}
        </Button>
      ) : result.length ? (
        result.map((clip) => (
          <div key={clip.clipId} className="f">
            <span>
              {new Date(clip.created).toLocaleString("zh-CN")} · {Math.ceil(clip.seconds)}{" "}
              {w.seconds}
            </span>
            <span className="v">
              <ClipActions clip={clip} removed={() => void retry()} />
            </span>
          </div>
        ))
      ) : (
        <small>{w.empty}</small>
      )}
    </div>
  );
}
