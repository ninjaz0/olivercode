import type { AppClient, AppSettings } from "@olivercode/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

interface Value {
  settings: AppSettings;
  // Shows the change at once and goes back if it could not be saved.
  update: (patch: Partial<AppSettings>) => Promise<void>;
}
const Context = createContext<Value | null>(null);
export function SettingsProvider({
  client,
  initial,
  children,
}: {
  client: AppClient;
  initial: AppSettings;
  children: ReactNode;
}) {
  const [settings, setSettings] = useState(initial);
  // Apply pending edits over the most recent confirmed settings. A notification
  // or a late save must not roll back a newer click while it is being written.
  const saved = useRef(initial);
  const pending = useRef(new Map<symbol, Partial<AppSettings>>());
  const tail = useRef(Promise.resolve());
  const sync = useCallback((base: AppSettings) => {
    saved.current = base;
    let next = base;
    for (const patch of pending.current.values()) next = { ...next, ...patch };
    setSettings(next);
  }, []);
  useEffect(() => client.settings.subscribe((e) => sync(e.settings)), [client, sync]);
  const value = useMemo<Value>(
    () => ({
      settings,
      update(patch) {
        const id = Symbol();
        pending.current.set(id, patch);
        sync(saved.current);
        const write = tail.current.then(async () => {
          try {
            saved.current = await client.settings.set(patch);
          } catch (e) {
            // A disconnected settings service may also fail the read.
            saved.current = await client.settings.get({}).catch(() => saved.current);
            throw e;
          } finally {
            pending.current.delete(id);
            sync(saved.current);
          }
        });
        tail.current = write.catch(() => {});
        return write;
      },
    }),
    [client, settings, sync],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSettings() {
  const value = useContext(Context);
  if (!value) throw new Error("no_settings");
  return value;
}
