import { useSpeechModel } from "../../../composer/VoiceModel.ts";
import { speeds, useLocalVoices } from "../../task/ReadAloudVoices.ts";
import { choice, group, item, row, Select, toggle } from "../Controls.tsx";
import type { Group } from "../catalog.ts";
import type { usePreferences } from "../useAction.ts";
import { Devices, Trial } from "./Devices.tsx";
import { Model } from "./Model.tsx";
import { details, voiceText as w } from "./text.ts";
import { type Change, type Voice, Words } from "./Words.tsx";
import "./voice.css";

function Reader({ voice, change }: { voice: Voice; change: Change }) {
  const voices = useLocalVoices();
  if (!voices.length) return <span className="k2">{w.noVoice}</span>;
  const options = voices.map(({ name, voiceURI, lang }, i) => ({
    label: voices.some((v, j) => j !== i && v.name === name) ? details.device(name, i + 1) : name,
    value: voiceURI,
    hint: lang,
  }));
  options.unshift({ label: w.defaultDevice, value: "", hint: "" });
  return (
    <Select
      label={w.reader}
      value={options.find((v) => v.value === voice.reader)?.label ?? w.defaultDevice}
      options={options}
      onChange={(id) => void change({ reader: id || undefined })}
    />
  );
}

export function useVoiceGroups(
  { settings: { voice }, save }: ReturnType<typeof usePreferences>,
  active: boolean,
): Group[] {
  const model = useSpeechModel(active);
  const change: Change = (patch) => {
    const next = { ...voice, ...patch };
    if (!next.microphone) delete next.microphone;
    if (!next.reader) delete next.reader;
    return save({ voice: next });
  };
  return [
    group(
      "",
      choice(
        w.where,
        voice.input ? "local" : "off",
        [
          ["local", w.local],
          ["off", w.off],
        ],
        (value) => void change({ input: value === "local" }),
      ),
      item(w.model, <Model {...model} />, w.download, w.remove, model.model?.name ?? ""),
      choice<Voice["language"]>(
        w.language,
        voice.language,
        [
          ["auto", w.auto],
          ["zh", w.zh],
          ["en", w.en],
        ],
        (language) => void change({ language }),
      ),
      item(w.words, <Words voice={voice} change={change} />, w.wordGuide),
      item(w.folderWords, <Words voice={voice} change={change} folder />),
    ),
    group(
      w.organize,
      toggle(w.drop, voice.dropFillers, (dropFillers) => void change({ dropFillers })),
    ),
    group(
      w.microphone,
      row(w.device, <Devices voice={voice} change={change} />),
      item(
        w.test,
        <Trial
          ready={model.model?.state === "ready"}
          enabled={voice.input && model.model?.state !== "unsupported"}
        />,
        w.testMic,
        w.testSpeech,
      ),
      choice<Voice["press"]>(
        w.press,
        voice.press,
        [
          ["auto", w.auto],
          ["hold", w.hold],
          ["toggle", w.toggle],
        ],
        (press) => void change({ press }),
      ),
    ),
    group(
      w.read,
      row(w.reader, <Reader voice={voice} change={change} />),
      choice<number>(
        w.speed,
        voice.rate,
        speeds.map((v) => [v, w.rate(v)]),
        (rate) => void change({ rate }),
      ),
    ),
  ];
}
