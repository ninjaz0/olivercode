import { handshake, type Vendor } from "./vendor.ts";
export const kimi: Vendor = {
  ...handshake,
  id: "kimi",
  name: "Kimi Code",
  command: "kimi",
  args: ["acp"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html",
  modes: { do: "native" },
  minimum: "0.9.0",
  registryId: "kimi-code",
};
