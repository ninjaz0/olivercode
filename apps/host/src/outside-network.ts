// Protocol boundary only. No implementation is registered in the desktop or
// CLI until there is an operator-owned public HTTPS origin and OAuth service.
import type { OutsideGrant } from "@olivercode/contracts";
import type { z } from "zod";

export interface Authorization {
  client: string;
  redirect: string;
  challenge: string;
}
export type Consent = z.infer<typeof OutsideGrant>;
export interface OutsideNetwork {
  authorize(input: Authorization, decision: Consent): Promise<string>;
  exchange(
    input: Omit<Authorization, "challenge"> & { code: string; verifier: string },
  ): Promise<string>;
  revoke(token: string): Promise<void>;
  subscribe(token: string, callback: string, until: number): Promise<void>;
  stream(
    token: string,
    after: number,
  ): AsyncIterable<{ seq: number; taskId: string; state: string }>;
}
