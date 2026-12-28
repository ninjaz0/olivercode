import { handshake, type Vendor } from "./vendor.ts";
export const muse: Vendor = {
  ...handshake,
  id: "muse",
  name: "Muse Code",
  command: "muse",
  args: ["acp"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/",
  modes: { do: "native" },
  registryId: "muse-code",
};
