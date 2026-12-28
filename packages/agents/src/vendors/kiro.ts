import { handshake, type Vendor } from "./vendor.ts";
export const kiro: Vendor = {
  ...handshake,
  id: "kiro",
  name: "Kiro",
  command: "kiro-cli",
  args: ["acp"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://kiro.dev/docs/cli/acp/",
  modes: { do: "native" },
  minimum: "1.25.0",
  minimumWindows: "2.0.0",
  registryId: "kiro",
};
