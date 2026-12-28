import { handshake, type Vendor } from "./vendor.ts";
export const buddy: Vendor = {
  ...handshake,
  id: "buddy",
  name: "WorkBuddy",
  command: "codebuddy",
  args: ["--acp"],
  login: { terminal: true, args: [] },
  homepage: "https://www.codebuddy.cn/docs/cli/acp",
  modes: { do: "native" },
  script: "https://www.codebuddy.cn/cli/install",
  registryId: "codebuddy-code",
};
