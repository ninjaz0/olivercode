import { SpeechProvider, voiceProviders } from "@olivercode/contracts";
import { useSpeechModel } from "../../../composer/VoiceModel.ts";
import { ReadSample } from "../../task/ReadAloud.tsx";
import { speeds, useLocalVoices } from "../../task/ReadAloudVoices.ts";
import { choice, group, item, row, Select, toggle } from "../Controls.tsx";
import type { Group } from "../catalog.ts";
import type { usePreferences } from "../useAction.ts";
import { Devices, Trial } from "./Devices.tsx";
import { Model } from "./Model.tsx";
import { Cleanup, Clips, Credentials } from "./Options.tsx";
import { details, voiceText as w } from "./text.ts";
import { type Change, type Voice, Words } from "./Words.tsx";
import "./voice.css";

function Reader({ voice, change }: { voice: Voice; change: Change }) {
  const voices = useLocalVoices(voice.readLanguage);
  if (!voices.length)
    return <span className="k2">{voice.readLanguage === "zh" ? w.noVoice : w.noEnglish}</span>;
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
  { settings, save }: ReturnType<typeof usePreferences>,
  active: boolean,
): Group[] {
  const { voice } = settings;
  const speech = settings.textModels.speech;
  const enabled = speech && speech.mode !== "off" && settings.textLimits.speech > 0;
  const model = useSpeechModel(active && voice.destination === "local", voice.model);
  const speaker = useSpeechModel(active && voice.narration === "melo", "melo");
  const remote = voice.destination !== "local" && voice.input ? voice.destination : undefined;
  const online =
    voice.narration !== "system" && voice.narration !== "melo" ? voice.narration : undefined;
  const services = SpeechProvider.options.map((p): [typeof p, string] => [
    p,
    voiceProviders[p].name,
  ]);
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
        !voice.input ? "off" : remote ? "online" : "local",
        [
          ["local", w.local],
          ["online", w.online],
          ["off", w.off],
        ],
        (value) =>
          void change({
            input: value !== "off",
            destination: value === "online" ? (remote ?? "openai") : "local",
            translate: false,
          }),
      ),
      ...(remote
        ? [
            choice(
              w.cloud,
              remote,
              services,
              (destination) => void change({ destination, translate: false }),
            ),
            row(
              w.model,
              voice.translate && remote === "openai"
                ? "whisper-1"
                : voiceProviders[remote].recognition,
            ),
            item(w.key, <Credentials key={remote} provider={remote} />),
            ...(remote === "openai"
              ? [
                  toggle(
                    w.translate,
                    voice.translate,
                    (translate) => void change({ translate }),
                    w.translateExpiry,
                  ),
                ]
              : []),
          ]
        : [
            choice<Voice["model"]>(
              w.decoder,
              voice.model,
              [
                ["int8", w.light],
                ["fp32", w.full],
              ],
              (model) => void change({ model }),
            ),
            item(
              w.model,
              <Model key={voice.model} {...model} />,
              w.download,
              w.remove,
              model.model?.name ?? "",
            ),
            toggle(
              w.preload,
              voice.preload,
              (preload) =>
                void change({
                  preload,
                  idleMinutes: preload && voice.idleMinutes === 0 ? 3 : voice.idleMinutes,
                }),
            ),
          ]),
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
      ...(!remote
        ? [
            item(w.words, <Words voice={voice} change={change} />, w.wordGuide),
            item(w.folderWords, <Words voice={voice} change={change} folder />),
          ]
        : []),
    ),
    group(
      w.organize,
      ...(voice.input && remote !== "openai"
        ? [
            toggle(
              w.translate,
              voice.translate,
              (translate) => void change({ translate }),
              enabled ? w.translateHint : w.translateNeedsModel,
            ),
          ]
        : []),
      toggle(w.pauses, voice.filterPauses, (filterPauses) => void change({ filterPauses })),
      ...(!remote
        ? [toggle(w.drop, voice.dropFillers, (dropFillers) => void change({ dropFillers }))]
        : []),
      item(
        w.organizeModel,
        <Cleanup settings={settings} save={save} change={change} />,
        w.correction,
        w.instruction,
      ),
    ),
    group(
      w.microphone,
      row(w.device, <Devices voice={voice} change={change} />, w.order, w.alternate),
      item(
        w.test,
        <Trial
          ready={!!remote || model.model?.state === "ready"}
          enabled={voice.input && (!!remote || model.model?.state !== "unsupported")}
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
      w.raw,
      choice<Voice["keepAudio"]>(
        w.raw,
        voice.keepAudio,
        [
          [0, w.never],
          [1, w.day],
          [7, w.week],
        ],
        (keepAudio) => void change({ keepAudio }),
      ),
      item(
        w.retain,
        <div className="sr">
          <small>{w.retain}</small>
        </div>,
      ),
      ...(voice.keepAudio ? [item(w.clips, <Clips key={voice.keepAudio} />)] : []),
    ),
    group(
      w.read,
      choice<Voice["narration"]>(
        w.narration,
        voice.narration,
        [["system", w.system], ["melo", "MeloTTS"], ...services],
        (narration) => void change({ narration, onlineVoice: "" }),
      ),
      choice<Voice["readLanguage"]>(
        w.readLanguage,
        voice.readLanguage,
        [
          ["zh", w.zh],
          ["en", w.en],
        ],
        (readLanguage) => void change({ readLanguage, reader: undefined }),
      ),
      ...(online
        ? [
            row(
              w.readerModel,
              voiceProviders[online].speech,
              online === "openai" ? w.ttsExpiry : "",
            ),
            choice<string>(
              w.reader,
              voice.onlineVoice || voiceProviders[online].voices[0][0],
              voiceProviders[online].voices.map(([id, name]) => [id, name]),
              (onlineVoice) => void change({ onlineVoice }),
            ),
            ...(online !== remote
              ? [item(w.key, <Credentials key={online} provider={online} />)]
              : []),
          ]
        : voice.narration === "melo"
          ? [item(w.speaker, <Model {...speaker} />)]
          : [row(w.reader, <Reader voice={voice} change={change} />, w.offlineOnly)]),
      choice<number>(
        w.speed,
        voice.rate,
        speeds.map((v) => [v, w.rate(v)]),
        (rate) => void change({ rate }),
      ),
      item(w.tryRead, <ReadSample />),
    ),
    group(
      w.idle,
      choice<Voice["idleMinutes"]>(
        w.idle,
        voice.idleMinutes,
        [
          [0, w.immediate],
          [1, w.minutes(1)],
          [3, w.minutes(3)],
          [10, w.minutes(10)],
          [30, w.minutes(30)],
        ],
        (idleMinutes) => void change({ idleMinutes, preload: !!idleMinutes && voice.preload }),
      ),
    ),
  ];
}
