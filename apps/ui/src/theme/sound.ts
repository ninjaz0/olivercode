import {
  type AppClient,
  type AppSettings,
  assetId,
  noticeMode,
  type SoundEvent,
} from "@olivercode/contracts";
import { base64 } from "./assets.ts";

export const tones = { finished: "bell", waiting: "drop", failed: "tap" } as const;
export const events = Object.keys(tones) as SoundEvent[];
export const rate = 24000;
const maxSamples = rate * 3;
export type SoundSettings = NonNullable<AppSettings["sounds"]>;
type Builtin = (typeof tones)[SoundEvent];
export function synth(name: Builtin) {
  // Three short transients. The bell has inharmonic partials, the drop sweeps up,
  // and the tap combines a low body with a quickly damped click.
  const duration = { bell: 0.44, drop: 0.26, tap: 0.19 }[name];
  return Float32Array.from({ length: Math.round(duration * rate) }, (_, i) => {
    const t = i / rate,
      u = 2 * Math.PI * t;
    const envelope = Math.min(1, t / 0.004, (duration - t) / 0.015) * Math.exp((-5 * t) / duration);
    const body =
      name === "bell"
        ? Math.sin(912 * u) + 0.28 * Math.sin(2163 * u)
        : name === "drop"
          ? Math.sin((490 + 1180 * t) * u)
          : Math.sin(233 * u) + 0.5 * Math.sin(1753 * u) * Math.exp(-90 * t);
    return 0.42 * body * envelope;
  });
}
export function encodePcm(samples: Float32Array) {
  if (!samples.length || samples.length > maxSamples) throw new Error("duration");
  const bytes = new Uint8Array(samples.length * 2),
    v = new DataView(bytes.buffer);
  for (const [i, s] of samples.entries())
    v.setInt16(i * 2, Math.round(32767 * Math.max(-1, Math.min(1, s))), true);
  return base64(bytes);
}
export function decodePcm(value: string) {
  const raw = atob(value);
  if (!raw.length || raw.length % 2 || raw.length > maxSamples * 2) throw new Error("pcm");
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Float32Array.from(
    { length: bytes.length / 2 },
    (_, i) => view.getInt16(i * 2, true) / 32768,
  );
}
export async function importSound(file: File) {
  if (!file.size || file.size > 2 * 1024 * 1024 || !/\.(wav|mp3)$/i.test(file.name))
    throw new Error("sound");
  const bytes = await file.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
  const signature = String.fromCharCode(...head);
  if (
    !(signature.startsWith("RIFF") && signature.endsWith("WAVE")) &&
    !signature.startsWith("ID3") &&
    !(head[0] === 255 && ((head[1] ?? 0) & 224) === 224)
  )
    throw new Error("format");
  const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
  if (audio.length > maxSamples || audio.numberOfChannels > 2 || !audio.length)
    throw new Error("duration");
  const mono = new Float32Array(audio.length);
  for (let n = 0; n < audio.numberOfChannels; n++) {
    const channel = audio.getChannelData(n);
    for (let i = 0; i < mono.length; i++)
      mono[i] = (mono[i] ?? 0) + (channel[i] ?? 0) / audio.numberOfChannels;
  }
  return encodePcm(mono);
}
type Settings = Pick<AppSettings, "notify" | "sounds">;
export function allowed(s: Settings, event: SoundEvent, focused: boolean) {
  const mode = noticeMode(s.notify, event);
  return !!(
    (mode === "sound" || mode === "both") &&
    (!focused || s.sounds?.foreground) &&
    (s.sounds?.volume ?? 65) > 0 &&
    s.sounds?.[event] !== "off"
  );
}
type Output = {
  ready: () => Promise<void>;
  play: (samples: Float32Array, volume: number) => () => void;
};
function webAudio(): Output {
  let context: AudioContext | undefined;
  return {
    async ready() {
      if (!context || context.state === "closed") context = new AudioContext();
      if (context.state !== "running") await context.resume();
    },
    play(samples, volume) {
      if (context?.state !== "running") throw new Error("output");
      const audio = context.createBuffer(1, samples.length, rate);
      audio.getChannelData(0).set(samples);
      const source = context.createBufferSource(),
        gain = context.createGain();
      gain.gain.value = (0.32 * volume) / 100;
      source.buffer = audio;
      source.connect(gain).connect(context.destination);
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
      };
      source.start();
      return () => source.stop();
    },
  };
}
export function createPlayer(client: AppClient, output = webAudio(), now = Date.now) {
  const cache = new Map<string, Promise<Float32Array>>();
  const playing = new Map<SoundEvent, { id: string; until: number; stop: () => void }>();
  let preview: (() => void) | undefined;
  async function load(id: string) {
    if (Object.hasOwn({ bell: true, tap: true, drop: true }, id)) return synth(id as Builtin);
    const asset = await client.appearance.get({ id: assetId.parse(id) });
    if (asset?.kind !== "sound") throw new Error("missing");
    return decodePcm(asset.value);
  }
  function samples(id: string) {
    let result = cache.get(id);
    if (!result) {
      result = load(id);
      cache.set(id, result);
      void result.catch(() => {
        if (cache.get(id) === result) cache.delete(id);
      });
    }
    return result;
  }
  function sync(s: Settings, focused: boolean) {
    const keep = new Set(events.map((event) => s.sounds?.[event] ?? tones[event]));
    for (const id of cache.keys()) if (!keep.has(id)) cache.delete(id);
    for (const [event, slot] of playing) {
      if (!allowed(s, event, focused) || slot.id !== (s.sounds?.[event] ?? tones[event])) {
        slot.stop();
        playing.delete(event);
      }
    }
  }
  return {
    sync,
    async warm(s: Settings) {
      if (!events.some((event) => allowed(s, event, false))) return;
      await Promise.all([
        output.ready(),
        ...events
          .filter((event) => allowed(s, event, false))
          .map((event) => samples(s.sounds?.[event] ?? tones[event])),
      ]);
    },
    async preview(id: string, volume: number) {
      preview?.();
      if (!volume || id === "off") return;
      const [audio] = await Promise.all([samples(id), output.ready()]);
      preview = output.play(audio, volume);
    },
    async notify(event: SoundEvent, at: number, get: () => Settings, focused: () => boolean) {
      const s = get();
      if (
        !allowed(s, event, focused()) ||
        Math.abs(now() - at) > 3000 ||
        (playing.get(event)?.until ?? 0) > now()
      )
        return;
      const id = s.sounds?.[event] ?? tones[event];
      // Reserve before loading. Other event types still play independently.
      const slot = { id, until: now() + 3000, stop: () => {} };
      playing.set(event, slot);
      try {
        const [audio] = await Promise.all([samples(id), output.ready()]);
        if (playing.get(event) !== slot) return;
        const next = get();
        if (
          !allowed(next, event, focused()) ||
          now() - at > 3000 ||
          (next.sounds?.[event] ?? tones[event]) !== id
        ) {
          playing.delete(event);
          return;
        }
        slot.stop = output.play(audio, next.sounds?.volume ?? 65);
        slot.until = now() + Math.max(1500, (1000 * audio.length) / rate);
      } catch (error) {
        if (playing.get(event) === slot) playing.delete(event);
        throw error;
      }
    },
  };
}
const players = new WeakMap<AppClient, ReturnType<typeof createPlayer>>();
export function playerFor(client: AppClient) {
  let player = players.get(client);
  if (!player) {
    player = createPlayer(client);
    players.set(client, player);
  }
  return player;
}
