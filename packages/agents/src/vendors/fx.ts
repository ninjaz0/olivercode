import { handshake, type Vendor } from "./vendor.ts";
export const fx: Vendor = {
  ...handshake,
  id: "fx",
  name: "fx",
  command: "fx",
  args: ["acp", "--ask"],
  login: { terminal: true, args: ["login"] },
  homepage: "https://fx.sh/docs/using-fx/acp",
  modes: { do: "ask" },
};
