import type { ConnectApi, Service } from "@olivercode/contracts";
import { memoryVault, type Vault } from "../../setup/src/secrets.ts";
import { type Archive, applications } from "./apps.ts";
import type { Machine } from "./config.ts";
import { discover } from "./discover.ts";
import { gateway, type Provider } from "./gateway.ts";
import { authorization } from "./login.ts";
import { reviewedRead } from "./read.ts";
import { type Resolve, switches } from "./scope.ts";
import { skillSource } from "./skills.ts";
import { plans, storage } from "./store.ts";

interface Options extends Machine {
  resolve: Resolve;
  archive?: Archive;
  vault?: Vault;
}

export async function createConnect(
  options: Options,
): Promise<Service<typeof ConnectApi> & { gateway: Provider }> {
  const db = await storage(options, options.vault ?? memoryVault());
  const apps = applications(options.archive);
  const retire = (id: string) => {
    sessions.retire(id);
    apps.retire(id);
  };
  const auth = authorization(db, retire);
  const sessions = gateway(db, auth, { readOnly: reviewedRead, snapshot: apps.snapshot });
  const manage = plans(db, auth.forServer, (id) => {
    auth.cancel(id);
    retire(id);
  });
  return {
    gateway: sessions,
    handlers: {
      ...manage,
      ...switches(db, options.resolve, auth.state, sessions.changed),
      ...skillSource(db, options.resolve),
      discover: () => discover(options.system.homeDir),
      login: auth.login,
      logout: auth.logout,
      showApp: apps.showApp,
      appLive: apps.appLive,
      appAction: async (input) => {
        await options.resolve({ taskId: input.taskId });
        return apps.appAction(input);
      },
    },
    subscribe: (listener) => db.subscribe(() => listener({ type: "changed" })),
    async close() {
      apps.close();
      await Promise.all([db.close(), auth.close(), sessions.close()]);
    },
  };
}
