import { dirname } from "node:path";
import {
  type AppSettings,
  type Service,
  ServiceError,
  type SpeechApi,
  type SpeechLanguage,
  type SpeechModel,
  type VoiceModel,
} from "@olivercode/contracts";
import { modelInfo, type modelStore, verifyBundledVad } from "./model.ts";
import { type Launch, launch } from "./process.ts";

export interface Options extends Launch {
  dropFillers: () => boolean;
  preferences?: () => AppSettings["voice"];
  idleMs?: number;
}
type Speech = Service<typeof SpeechApi>;
type Listener = Parameters<Speech["subscribe"]>[0];
type Decoder = ReturnType<typeof launch>;
type Session = {
  id: string;
  seq: number;
  bytes: number;
  finishing: boolean;
  detect: boolean;
  abort: AbortController;
  queue: Promise<unknown>;
  watchdog?: NodeJS.Timeout;
};
const ok = { ok: true } as const;
const mainOnly = async (): Promise<never> => {
  throw new ServiceError("access_denied");
};
export function service(
  options: Options,
  enabled: boolean,
  makeStore: typeof modelStore,
): Speech & {
  importFrom(dir: string, model?: VoiceModel): Promise<void>;
  warm(): void;
  refresh(): void;
} {
  const listeners = new Set<Listener>();
  const children = new Set<Promise<void>>();
  const stores = new Map<VoiceModel, ReturnType<typeof modelStore>>();
  let active: Session | undefined;
  let decoder: Decoder | undefined, reader: Decoder | undefined;
  let loaded: string | undefined, readerSession: string | undefined;
  let idle: NodeJS.Timeout | undefined, readIdle: NodeJS.Timeout | undefined;
  let decoderInfo: SpeechModel | undefined, readerInfo: SpeechModel | undefined;
  let changing: Promise<void> | undefined;
  const lifetime = new AbortController();
  const prefs = options.preferences;
  const selected = () => prefs?.().model ?? "int8";
  const releaseMs = () => options.idleMs ?? (prefs?.().idleMinutes ?? 3) * 60000;
  function emit(event: Parameters<Listener>[0]) {
    if (!lifetime.signal.aborted) for (const listener of listeners) listener(event);
  }
  function store(id: VoiceModel = selected()) {
    let result = stores.get(id);
    if (!result) {
      result = makeStore(
        options.dataDir,
        (model) => emit({ type: "model", model }),
        undefined,
        undefined,
        id,
      );
      stores.set(id, result);
    }
    return result;
  }
  function available() {
    if (!enabled || lifetime.signal.aborted) throw new ServiceError("unsupported");
    if (changing || active || readerSession) throw new ServiceError("speech_busy");
  }
  function clear() {
    clearTimeout(active?.watchdog);
    active?.abort.abort();
    active = undefined;
  }
  function loadedEvent(model: SpeechModel | undefined, loaded: boolean) {
    if (model) emit({ type: "model", model: { ...model, loaded } });
  }
  function discard() {
    clearTimeout(idle);
    const old = decoder;
    decoder = undefined;
    loaded = undefined;
    loadedEvent(decoderInfo, false);
    decoderInfo = undefined;
    old?.stop("cancelled");
    return old?.exited;
  }
  function stopReader() {
    clearTimeout(readIdle);
    const old = reader;
    reader = undefined;
    readerSession = undefined;
    loadedEvent(readerInfo, false);
    readerInfo = undefined;
    old?.stop("cancelled");
    return old?.exited;
  }
  function track(child: Decoder) {
    children.add(child.exited);
    void child.exited.then(() => children.delete(child.exited));
    return child;
  }
  function getDecoder(language: SpeechLanguage, id: VoiceModel | "detect") {
    const key = `${id}/${language}`;
    if (loaded !== key) discard();
    if (!decoder) {
      const child = launch(
        id === "detect" ? { ...options, dataDir: dirname(options.worker) } : options,
        () => {
          if (child !== decoder) return;
          decoder = undefined;
          loaded = undefined;
          loadedEvent(decoderInfo, false);
          decoderInfo = undefined;
          clear();
        },
      );
      decoder = track(child);
      loaded = key;
    }
    return decoder;
  }
  function scheduleDecoder() {
    clearTimeout(idle);
    if (decoder && !active) idle = setTimeout(discard, releaseMs());
  }
  function scheduleReader() {
    clearTimeout(readIdle);
    if (reader && !readerSession) readIdle = setTimeout(stopReader, releaseMs());
  }
  function watch(session: Session) {
    clearTimeout(session.watchdog);
    session.watchdog = setTimeout(() => {
      if (active === session) {
        clear();
        discard();
      }
    }, 45000);
  }
  function current(id: string) {
    if (!active || active.id !== id || active.finishing) throw new ServiceError("speech_inactive");
    return active;
  }
  function enqueue<T>(session: Session, work: (child: Decoder) => Promise<T>) {
    const result = session.queue.then(async () => {
      if (!decoder || active !== session) throw new ServiceError("cancelled");
      watch(session);
      return work(decoder);
    });
    session.queue = result;
    return result;
  }
  async function begin(
    sessionId: string,
    language: SpeechLanguage,
    words: string[],
    id: VoiceModel | "detect",
  ) {
    if (!enabled || lifetime.signal.aborted) throw new ServiceError("unsupported");
    if (active || changing) throw new ServiceError("speech_busy");
    clearTimeout(idle);
    const session: Session = {
      id: sessionId,
      seq: 0,
      bytes: 0,
      finishing: false,
      detect: id === "detect",
      abort: new AbortController(),
      queue: Promise.resolve(),
    };
    active = session;
    watch(session);
    session.queue = (async () => {
      let checked: SpeechModel | undefined;
      if (id !== "detect") {
        const files = store(id);
        if (files.busy()) throw new ServiceError("model_missing");
        // A warm process already owns the verified weights. A new process
        // must verify its own copy before opening any native model files.
        if (!decoder || !decoderInfo || loaded !== `${id}/${language}`) {
          checked = await files.status(session.abort.signal);
          if (checked.state !== "ready") throw new ServiceError("model_missing");
        }
        await files.prepare(session.abort.signal);
      } else await verifyBundledVad(dirname(options.worker), session.abort.signal);
      if (session !== active || id === "melo") throw new ServiceError("cancelled");
      if (!checked && id !== "detect" && (!decoder || !decoderInfo))
        throw new ServiceError("cancelled");
      await getDecoder(language, id).call({
        type: "start",
        language,
        model: id,
        filterPauses: prefs?.().filterPauses,
        words: words.filter((word) => word.length <= 40).slice(0, 500),
        dropFillers: options.dropFillers(),
      });
      if (checked && session === active) {
        decoderInfo = checked;
        loadedEvent(checked, true);
      }
    })();
    try {
      await session.queue;
      if (active !== session) throw new ServiceError("cancelled");
      return ok;
    } catch (error) {
      if (session === active) {
        clear();
        discard();
      }
      throw error instanceof ServiceError ? error : new ServiceError("speech_failed");
    }
  }
  async function speak(sessionId: string, text?: string) {
    if (!enabled || lifetime.signal.aborted) throw new ServiceError("unsupported");
    if (changing || readerSession) throw new ServiceError("speech_busy");
    readerSession = sessionId;
    clearTimeout(readIdle);
    try {
      let checked: SpeechModel | undefined;
      if (!reader) {
        checked = await store("melo").status(lifetime.signal);
        if (checked.state !== "ready") throw new ServiceError("model_missing");
        if (readerSession !== sessionId) throw new ServiceError("cancelled");
        const child = launch({ ...options, timeoutMs: 45000 }, () => {
          if (reader === child) {
            reader = undefined;
            loadedEvent(readerInfo, false);
            readerInfo = undefined;
          }
        });
        reader = track(child);
      }
      const value = await reader.call(text ? { type: "synthesize", text } : { type: "warmReader" });
      if (checked && readerSession === sessionId) {
        readerInfo = checked;
        loadedEvent(checked, true);
      }
      return value;
    } finally {
      if (readerSession === sessionId) {
        readerSession = undefined;
        scheduleReader();
      }
    }
  }
  async function exclusive(work: () => Promise<void>) {
    available();
    changing = work();
    try {
      await changing;
    } finally {
      changing = undefined;
    }
  }
  const busy = () => Array.from(stores.values()).some((s) => s.busy());
  const handlers: Speech["handlers"] = {
    // No renderer or worker receives a key, folder grant or recording path through this service.
    prepareOnline: mainOnly,
    keyStatus: mainOnly,
    setKey: mainOnly,
    deleteKey: mainOnly,
    importModel: mainOnly,
    recordings: mainOnly,
    listen: mainOnly,
    attach: mainOnly,
    erase: mainOnly,
    saveCopy: mainOnly,
    async status({ model = selected() }) {
      if (!enabled) return { ...modelInfo, id: model, state: "unsupported" };
      if (model === "melo" && readerInfo) return { ...readerInfo, loaded: true };
      if (decoderInfo && loaded?.startsWith(`${model}/`)) return { ...decoderInfo, loaded: true };
      const info = await store(model).status();
      return { ...info, loaded: model === "melo" ? !!reader : !!loaded?.startsWith(`${model}/`) };
    },
    async download({ model }) {
      available();
      if (busy()) throw new ServiceError("speech_busy");
      if (model === "melo") stopReader();
      else discard();
      store(model).download();
      return ok;
    },
    async cancelDownload({ model }) {
      await store(model).cancel();
      return ok;
    },
    async removeModel({ model = selected() }) {
      await exclusive(async () => {
        await store(model).cancel();
        if (busy()) throw new ServiceError("speech_busy");
        await (model === "melo" ? stopReader() : discard());
        await store(model).remove();
      });
      return ok;
    },
    async preload({ model = selected() }) {
      available();
      if (model === "melo") await speak("preload");
      else {
        await begin("preload", prefs?.().language ?? "auto", [], model);
        clear();
        scheduleDecoder();
      }
      return ok;
    },
    async unload({ model = selected() }) {
      available();
      await (model === "melo" ? stopReader() : discard());
      return ok;
    },
    async synthesize({ sessionId, text, source }) {
      if (source !== "melo") return mainOnly();
      return { audio: await speak(sessionId, text) };
    },
    async cancelSynthesis({ sessionId }) {
      if (readerSession === sessionId) await stopReader();
      return ok;
    },
    async start({ sessionId, language, words, destination }) {
      return begin(
        sessionId,
        language,
        words,
        destination && destination !== "local" ? "detect" : selected(),
      );
    },
    async push({ sessionId, seq, pcm }) {
      const session = current(sessionId);
      const bytes = Buffer.byteLength(pcm, "base64");
      if (
        seq !== session.seq ||
        !bytes ||
        bytes % 2 ||
        bytes > 32000 ||
        session.bytes + bytes > 300 * 32000
      )
        throw new ServiceError("invalid_audio");
      session.seq++;
      session.bytes += bytes;
      return enqueue(session, async (child) => {
        const text = await child.call({ type: "push", pcm });
        if (text && session === active && !session.detect)
          emit({ type: "partial", sessionId, text });
        return ok;
      });
    },
    async finish({ sessionId }) {
      const session = current(sessionId);
      session.finishing = true;
      return enqueue(session, async (child) => {
        const text = await child.call({ type: "finish" });
        if (active !== session) throw new ServiceError("cancelled");
        clear();
        scheduleDecoder();
        return session.detect ? { text: "", regions: JSON.parse(text) } : { text };
      });
    },
    async cancel({ sessionId }) {
      if (active?.id === sessionId) {
        clear();
        await discard();
      }
      return ok;
    },
  };
  return {
    handlers,
    async importFrom(dir, model = selected()) {
      await exclusive(async () => {
        if (busy()) throw new ServiceError("speech_busy");
        await (model === "melo" ? stopReader() : discard());
        await store(model).reuse(dir, lifetime.signal);
      });
    },
    warm() {
      const current = prefs?.();
      if (current?.preload && current.input && current.destination === "local" && releaseMs() > 0)
        void handlers.preload({}).catch(() => {});
    },
    refresh() {
      const p = prefs?.();
      if (
        !active &&
        (!p?.input || p.destination !== "local" || loaded !== `${selected()}/${p.language}`)
      )
        discard();
      if (!readerSession && p?.narration !== "melo") stopReader();
      scheduleDecoder();
      scheduleReader();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      lifetime.abort();
      listeners.clear();
      clear();
      discard();
      stopReader();
      await Promise.all([changing, ...Array.from(stores.values(), (s) => s.cancel()), ...children]);
    },
  };
}
