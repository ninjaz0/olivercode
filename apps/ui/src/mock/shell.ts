import type { Client, ShellApi } from "@olivercode/contracts";
import { missing } from "./missing.ts";

export const shellMock = (): Client<typeof ShellApi> =>
  missing<Client<typeof ShellApi>>("shell", {
    info: async () => ({
      version: "0.1.0",
      platform: new URLSearchParams(location.search).get("os") === "mac" ? "darwin" : "win32",
      titleBar: { left: 0, right: 138, height: 48 },
      homeDir: "C:\\Users\\you",
    }),
  });
