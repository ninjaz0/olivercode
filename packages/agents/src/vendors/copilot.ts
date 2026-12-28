import { handshake, type Vendor } from "./vendor.ts";
export const copilot: Vendor = {
  ...handshake,
  id: "copilot",
  name: "GitHub Copilot",
  command: "copilot",
  args: ["--acp", "--stdio", "--no-auto-update"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server",
  modes: { do: "native" },
  registryId: "github-copilot-cli",
};
