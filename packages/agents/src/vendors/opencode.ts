import { handshake, type Vendor } from "./vendor.ts";
export const opencode: Vendor = {
  ...handshake,
  id: "opencode",
  name: "OpenCode",
  command: "opencode",
  args: ["acp"],
  login: { terminal: true, args: ["auth", "login"] },
  homepage: "https://opencode.ai/docs/cli/acp/",
  modes: { do: "native" },
  registryId: "opencode",
};
