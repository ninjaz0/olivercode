import {
  type Service,
  ServiceError,
  type SpeechApi,
  type SpeechLanguage,
} from "@olivercode/contracts";
import { modelInfo, type modelStore } from "./model.ts";
import { type Launch, launch } from "./process.ts";

export interface Options extends Launch {
  dropFillers: () => boolean;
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
  abort: AbortController;
  queue: Promise<unknown>;
  watchdog?: NodeJS.Timeout;
};
const ok = { ok: true } as const;
export function service(options: Options, enabled: boolean, makeStore: typeof modelStore): Speech {
  const listeners = new Set<Listener>();
  const children = new Set<Promise<void>>();
  let active: Session | undefined;
  let decoder: Decoder | undefined;
  let loaded: SpeechLanguage | undefined;
  let idle: NodeJS.Timeout | undefined;
  let removing: Promise<void> | undefined;
  let closed = false;
  function emit(event: Parameters<Listener>[0]) {
    if (!closed) for (const listener of listeners) listener(event);
  }
  const store = makeStore(options.dataDir, (model) => emit({ type: "model", model }));
  function requireAvailable() {
    if (!enabled || closed) throw new ServiceError("unsupported");
    if (removing || active) throw new ServiceError("speech_busy");
  }
  function clearSession() {
    clearTimeout(active?.watchdog);
    active?.abort.abort();
    active = undefined;
  }
  function discard() {
    clearTimeout(idle);
    const previous = decoder;
    decoder = undefined;
    loaded = undefined;
    previous?.stop("cancelled");
    return previous?.exited;
  }
  function getDecoder(language: SpeechLanguage) {
    if (loaded !== language) discard();
    if (!decoder) {
      const child = launch(options, () => {
        if (child !== decoder) return;
        decoder = undefined;
        clearSession();
      });
      children.add(child.exited);
      void child.exited.then(() => children.delete(child.exited));
      decoder = child;
      loaded = language;
    }
    return decoder;
  }
  function watch(session: Session) {
    clearTimeout(session.watchdog);
    session.watchdog = setTimeout(() => {
      if (active === session) {
        clearSession();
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
  return {
    handlers: {
      async status() {
        if (!enabled) return { ...modelInfo, state: "unsupported" };
        return store.status();
      },
      async download() {
        requireAvailable();
        discard();
        store.download();
        return ok;
      },
      async cancelDownload() {
        await store.cancel();
        return ok;
      },
      async removeModel() {
        requireAvailable();
        removing = (async () => {
          await discard();
          await store.cancel();
          await Promise.all(children);
          await store.remove();
        })();
        try {
          await removing;
        } finally {
          removing = undefined;
        }
        return ok;
      },
      async start({ sessionId, language, words }) {
        requireAvailable();
        if (store.busy()) throw new ServiceError("model_missing");
        clearTimeout(idle);
        const session: Session = {
          id: sessionId,
          seq: 0,
          bytes: 0,
          abort: new AbortController(),
          finishing: false,
          queue: Promise.resolve(),
        };
        active = session;
        watch(session);
        session.queue = (async () => {
          const model = await store.status(session.abort.signal);
          if (session !== active) throw new ServiceError("cancelled");
          if (model.state !== "ready") throw new ServiceError("model_missing");
          await store.prepare(session.abort.signal);
          if (session !== active) throw new ServiceError("cancelled");
          await getDecoder(language).call({
            type: "start",
            language,
            words: words.filter((word) => word.length <= 40).slice(0, 500),
            dropFillers: options.dropFillers(),
          });
        })();
        try {
          await session.queue;
          if (session !== active) throw new ServiceError("cancelled");
          return ok;
        } catch (error) {
          if (session === active) {
            clearSession();
            discard();
          }
          throw error instanceof ServiceError ? error : new ServiceError("speech_failed");
        }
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
          if (text && session === active) emit({ type: "partial", sessionId, text });
          return ok;
        });
      },
      async finish({ sessionId }) {
        const session = current(sessionId);
        session.finishing = true;
        return enqueue(session, async (child) => {
          const text = await child.call({ type: "finish" });
          if (active !== session) throw new ServiceError("cancelled");
          clearSession();
          idle = setTimeout(discard, options.idleMs ?? 180000);
          return { text };
        });
      },
      async cancel({ sessionId }) {
        if (active?.id === sessionId) {
          clearSession();
          await discard();
        }
        return ok;
      },
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      closed = true;
      listeners.clear();
      clearSession();
      discard();
      await Promise.all([store.cancel(), removing, ...children]);
    },
  };
}
