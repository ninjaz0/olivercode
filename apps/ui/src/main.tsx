import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/prototype.css";
import "./styles/app.css";
import { App } from "./app/App.tsx";
import { ClientProvider } from "./app/client.tsx";
import { initWindows, owner } from "./app/ownership.ts";
import { SettingsProvider } from "./app/settings.tsx";
import { AppStore, StoreContext } from "./app/store.ts";
import { ComputerProvider, noComputers } from "./computers/state.tsx";
import { ToastHost } from "./kit/overlay.tsx";
import { prepareResources } from "./theme/assets.ts";

async function start() {
  const root = document.getElementById("root");
  if (!root) throw new Error("no_root");
  // The made-up data is loaded only when there is no desktop app behind the page.
  const client = window.olivercode ?? (await import("./mock/client.ts")).createMockClient();
  await initWindows(client);
  const settings = await client.settings.get({});
  await prepareResources(client, settings.appearance);
  // A task window only reaches its own task. Failing to read the list must not keep the
  // main window from opening either.
  const initial = owner
    ? noComputers
    : await client.computers.overview({}).catch(() => noComputers);
  const store = new AppStore(client);
  createRoot(root).render(
    <StrictMode>
      <ClientProvider client={client}>
        <StoreContext.Provider value={store}>
          <SettingsProvider client={client} initial={settings}>
            <ToastHost>
              <ComputerProvider initial={initial}>
                <App />
              </ComputerProvider>
            </ToastHost>
          </SettingsProvider>
        </StoreContext.Provider>
      </ClientProvider>
    </StrictMode>,
  );
}
void start();
