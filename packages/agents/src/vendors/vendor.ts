// ACP v1 is the upper bound. A live handshake and an exact mode receipt are
// still required. Do not infer approval policy from a marketing feature name.
export interface Vendor {
  id: string;
  name: string;
  command: string;
  args: string[];
  login: { terminal: boolean; args: string[] };
  homepage: string;
  minimum?: string;
  minimumWindows?: string;
  script?: string;
  registryId?: string;
  modes: { do: "native" | "default" | "ask" };
  capabilities: { protocol: 1; options: "probe"; quota: "probe"; resume: "probe" };
  errors: { auth: -32000; cancelled: -32800; missing: -32002 };
}
export const handshake = {
  capabilities: { protocol: 1, options: "probe", quota: "probe", resume: "probe" },
  errors: { auth: -32000, cancelled: -32800, missing: -32002 },
} as const;
