import { handshake, type Vendor } from "./vendor.ts";
export const trae: Vendor = {
  ...handshake,
  id: "trae",
  name: "Trae",
  command: "traecli",
  args: ["acp", "serve"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://docs.trae.cn/cli_agent-client-protocol",
  modes: { do: "default" },
  script: "https://trae.cn/trae-cli/install",
};
