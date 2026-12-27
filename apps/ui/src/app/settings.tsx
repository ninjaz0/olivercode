import type { AppClient, AppSettings } from "@olivercode/contracts";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { settingsWriter } from "./settingsWriter.ts";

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
  const { sync, update } = useMemo(
    () => settingsWriter(client.settings, initial, setSettings),
    [client, initial],
  );
  useEffect(() => client.settings.subscribe((e) => sync(e.settings)), [client, sync]);
  const value = useMemo<Value>(() => ({ settings, update }), [settings, update]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSettings() {
  const value = useContext(Context);
  if (!value) throw new Error("no_settings");
  return value;
}
