// Made-up data for working on the interface in a browser. Nothing here touches files or programs.
import { type AppClient, AppSettings } from "@olivercode/contracts";
import { MockEngine } from "./engine.ts";
import { filesMock } from "./files.ts";
import { setupMock } from "./setup.ts";
import { shellMock } from "./shell.ts";
import { terminalMock } from "./terminal.ts";
import { toolsMock } from "./tools.ts";

export function createMockClient(): AppClient {
  let settings = AppSettings.parse({});
  const listeners = new Set<(event: { type: "changed"; settings: AppSettings }) => void>();
  return {
    engine: new MockEngine(),
    files: filesMock(),
    terminal: terminalMock(),
    tools: toolsMock(),
    setup: setupMock(),
    shell: shellMock(),
    settings: {
      get: async () => settings,
      set: async (patch) => {
        settings = AppSettings.parse({ ...settings, ...patch });
        for (const l of listeners) l({ type: "changed", settings });
        return settings;
      },
      subscribe: (l) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
    },
  };
}
