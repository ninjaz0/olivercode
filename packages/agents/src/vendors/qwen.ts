import { handshake, type Vendor } from "./vendor.ts";
export const qwen: Vendor = {
  ...handshake,
  id: "qwen",
  name: "Qwen Code",
  command: "qwen",
  args: ["--acp", "--approval-mode", "default"],
  login: { terminal: true, args: [] },
  homepage: "https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/",
  modes: { do: "default" },
  registryId: "qwen-code",
};
