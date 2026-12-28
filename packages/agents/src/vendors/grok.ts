import { handshake, type Vendor } from "./vendor.ts";
export const grok: Vendor = {
  ...handshake,
  id: "grok",
  name: "Grok Build",
  command: "grok",
  args: ["--no-auto-update", "agent", "stdio"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://docs.grok.com/build/cli/headless-scripting",
  modes: { do: "native" },
  registryId: "grok-build",
};
