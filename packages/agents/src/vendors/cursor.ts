import { handshake, type Vendor } from "./vendor.ts";
export const cursor: Vendor = {
  ...handshake,
  id: "cursor",
  name: "Cursor",
  command: "cursor-agent",
  args: ["acp"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://cursor.com/docs/cli/acp",
  modes: { do: "native" },
  registryId: "cursor",
};
