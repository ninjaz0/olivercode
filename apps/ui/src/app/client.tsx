import type { AppClient } from "@olivercode/contracts";
import { createContext, type ReactNode, useContext } from "react";

// The desktop preload puts the real client here. Without it the page runs on made-up data.
declare global {
  interface Window {
    olivercode?: AppClient;
  }
}
const Context = createContext<AppClient | null>(null);
export function ClientProvider({ client, children }: { client: AppClient; children: ReactNode }) {
  return <Context.Provider value={client}>{children}</Context.Provider>;
}
export function useClient() {
  const client = useContext(Context);
  if (!client) throw new Error("no_client");
  return client;
}
