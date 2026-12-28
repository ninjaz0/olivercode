import {
  type AppClient,
  type AppSettings,
  limitPermission,
  type ManagedPolicy,
  type PermissionMode,
} from "@olivercode/contracts";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { owner } from "./ownership.ts";
import { settingsWriter } from "./settingsWriter.ts";

interface Value {
  policy?: ManagedPolicy;
  permissionCeiling?: PermissionMode;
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
  const { foreground, hidden } = settings.aiHealth ?? {};
  useEffect(() => {
    if (owner || (!foreground && !hidden)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    function schedule() {
      clearTimeout(timer);
      const minutes = document.hidden ? hidden : foreground;
      if (!minutes || closed) return;
      timer = setTimeout(() => {
        void client.setup
          .refresh({})
          .catch(() => {})
          .finally(schedule);
      }, minutes * 60_000);
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [client, foreground, hidden]);
  const [ceiling, setCeiling] = useState<PermissionMode>();
  const [policy, setPolicy] = useState<ManagedPolicy>();
  const permissionCeiling = policy?.permissionCeiling
    ? limitPermission(policy.permissionCeiling, ceiling)
    : ceiling;
  useEffect(() => {
    let active = true;
    if (!owner)
      void client.local
        .policy({})
        .then(({ policy }) => {
          if (active) setPolicy(policy);
        })
        .catch(() => {});
    void client.setup
      .policy({})
      .then((r) => {
        if (active) setCeiling(r.permissionCeiling);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [client]);
  const { sync, update } = useMemo(
    () =>
      owner
        ? {
            sync: (next: AppSettings) =>
              setSettings((old) => ({
                ...next,
                sidebar: {
                  ...next.sidebar,
                  rightOpen: old.sidebar.rightOpen,
                  rightWidth: old.sidebar.rightWidth,
                },
              })),
            update: async (patch: Partial<AppSettings>) =>
              setSettings((old) => ({ ...old, ...patch })),
          }
        : settingsWriter(client.settings, initial, setSettings),
    [client, initial],
  );
  useEffect(() => client.settings.subscribe((e) => sync(e.settings)), [client, sync]);
  const value = useMemo<Value>(
    () => ({ settings, update, permissionCeiling, policy }),
    [settings, update, permissionCeiling, policy],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSettings() {
  const value = useContext(Context);
  if (!value) throw new Error("no_settings");
  return value;
}
