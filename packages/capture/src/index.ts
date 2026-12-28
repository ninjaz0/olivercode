import { randomUUID } from "node:crypto";
import {
  type CaptureMethods,
  type CaptureSettings,
  type Handlers,
  ServiceError,
} from "@olivercode/contracts";
import { recognize } from "./recognize.ts";

type Source = { id: string; name: string };
type Dependencies<T> = {
  preferences: () => CaptureSettings;
  available: () => boolean;
  windows: () => Promise<T[]>;
  portal?: () => Promise<string | undefined>;
  read?: typeof recognize;
};

export function createCapture<T extends Source>(deps: Dependencies<T>) {
  type Session = {
    id: string;
    sources: Map<string, T>;
    controller: AbortController;
    choice?: T;
    deadline?: NodeJS.Timeout;
    captured?: boolean;
    reading?: boolean;
  };
  let active: Session | undefined;
  const available = () => deps.available() && deps.preferences().enabled;
  function reset() {
    const previous = active;
    active = undefined;
    previous?.controller.abort();
    clearTimeout(previous?.deadline);
  }
  function current(id: string) {
    if (!available() || !active || active.id !== id) throw new ServiceError("capture_expired");
    return active;
  }
  function expire(session: Session, ms: number) {
    clearTimeout(session.deadline);
    session.deadline = setTimeout(() => {
      if (active === session) reset();
    }, ms).unref();
  }
  function take() {
    if (!available() || !active?.choice) return;
    const source = active.choice;
    active.choice = undefined;
    active.captured = true;
    expire(active, 120000);
    return source;
  }
  const handlers: Handlers<{ methods: typeof CaptureMethods; events: never }> = {
    async captureList({ requestId }) {
      if (!available()) throw new ServiceError("capture_disabled");
      if (active) throw new ServiceError("capture_busy");
      const session: Session = {
        id: requestId,
        sources: new Map(),
        controller: new AbortController(),
      };
      active = session;
      expire(session, 120000);
      try {
        if (deps.portal) {
          const image = await deps.portal();
          if (!image) throw new ServiceError("capture_cancelled");
          current(requestId).captured = true;
          return { windows: [], image };
        }
        const sources = await deps.windows();
        current(requestId);
        const windows = [];
        for (const source of sources) {
          // Never offer screens or this process's own windows.
          if (!/^window:[^:]+:0$/.test(source.id)) continue;
          const id = randomUUID();
          session.sources.set(id, source);
          windows.push({ id, title: source.name.slice(0, 512) });
        }
        return { windows };
      } catch (error) {
        if (active === session) reset();
        throw error;
      }
    },
    async captureChoose({ requestId, id }) {
      const session = current(requestId);
      const source = session.sources.get(id);
      if (!source) throw new ServiceError("capture_expired");
      session.sources.clear();
      session.choice = source;
      expire(session, 5000);
      return {};
    },
    async captureText({ requestId, image }) {
      const session = current(requestId);
      if (!session.captured || session.reading || !deps.preferences().includeText)
        throw new ServiceError("capture_expired");
      session.reading = true;
      const text = await (deps.read ?? recognize)(image, session.controller.signal);
      current(requestId);
      if (!deps.preferences().includeText) throw new ServiceError("capture_expired");
      return { text };
    },
    async captureCancel({ requestId }) {
      if (active?.id === requestId) reset();
      return { ok: true };
    },
  };
  return { handlers, reset, take, armed: () => available() && !!active?.choice };
}
