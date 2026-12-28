import { assetId, type SoundEvent } from "@olivercode/contracts";
import { useClient } from "../../../app/client.tsx";
import { Button } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { storeAsset } from "../../../theme/assets.ts";
import { events, importSound, playerFor, tones } from "../../../theme/sound.ts";
import { group, row, Select, toggle } from "../Controls.tsx";
import { PickFile, type Prefs, Slider } from "./common.tsx";
import { words as t } from "./text.ts";

function SoundRow({ prefs, event }: { prefs: Prefs; event: SoundEvent }) {
  const client = useClient(),
    toast = useToast();
  const { settings, save } = prefs;
  const sounds = settings.sounds;
  const selected = sounds?.[event] ?? tones[event];
  const volume = sounds?.volume ?? 65;
  const update = (value: string) => save({ sounds: { ...sounds, [event]: value } });
  const custom = assetId.safeParse(selected).success;
  const options = (["bell", "drop", "tap", "off"] as const).map((name) => ({
    label: t[name],
    value: name,
  }));
  async function change(name: string) {
    if ((await update(name)) && custom)
      await client.appearance.release({ id: selected }).catch(() => toast(t.error));
  }
  async function choose(file: File) {
    const value = await importSound(file);
    await storeAsset(client, { kind: "sound", value }, update, selected);
  }
  return (
    <>
      <Select
        label={t[event]}
        value={options.find((o) => o.value === selected)?.label ?? t.custom}
        options={options}
        onChange={(name) => void change(name)}
      />
      <PickFile accept=".wav,.mp3" onPick={choose} error={t.audioError} />
      <Button
        size="sm"
        disabled={selected === "off" || !volume}
        onClick={() =>
          void playerFor(client)
            .preview(selected, volume)
            .catch(() => toast(t.noDevice))
        }
      >
        {t.try}
      </Button>
    </>
  );
}
export function soundGroup(prefs: Prefs) {
  const sounds = prefs.settings.sounds;
  return group(
    t.sounds,
    ...events.map((event) =>
      row(
        t[event],
        <SoundRow prefs={prefs} event={event} />,
        "",
        t.try,
        t.custom,
        t.bell,
        t.drop,
        t.tap,
      ),
    ),
    row(
      t.volume,
      <Slider
        label={t.volume}
        value={sounds?.volume ?? 65}
        save={(volume) => void prefs.save({ sounds: { ...sounds, volume } })}
      />,
    ),
    toggle(
      t.foregroundSound,
      !!sounds?.foreground,
      (foreground) => void prefs.save({ sounds: { ...sounds, foreground } }),
    ),
  );
}
