import type { DeviceCheck, DeviceInfo, DeviceSettings } from "@olivercode/contracts";
import type { Connection } from "./host.ts";

// Implemented by the owner of an already paired connection. No hostnames,
// adb ports, SSH options or credentials are accepted from a task or renderer.
export interface PairedDeviceHost {
  readonly hostId: string;
  readonly kind: "android" | "mac";
  check(signal: AbortSignal): Promise<DeviceCheck>;
  open(
    request: { taskId: string; deviceId: string; gpu: DeviceSettings["gpu"] },
    signal: AbortSignal,
  ): Promise<RemoteView>;
}

export interface RemoteView extends Connection {
  readonly sessionId: string;
  // Pull one PNG via screenshot() when a live stream is unavailable.
  frames?(signal: AbortSignal): AsyncIterable<Buffer>;
  // Detach from this view only. Power-off and lease return are separate.
  close(signal: AbortSignal): Promise<void>;
}

type InventoryItem = {
  device: DeviceInfo;
  registered: boolean;
  // Some iPhones can only be viewed on a compatible host, or not at all.
  display: "interactive" | "view" | "unavailable";
  restriction?: string;
};
type Quote = {
  quoteId: string;
  deviceId: string;
  expiresAt: number;
  minutes: number;
  currency: string;
  maxCostMinor: number;
};
type LeaseState =
  | { state: "unknown" }
  | { state: "active"; leaseId: string; expiresAt: number }
  | { state: "released"; receipt: string; wiped: boolean };

// An adapter is account-scoped. Reconcile by the same requestId after a
// timeout or restart. Unknown is not a release receipt or permission to retry.
export interface DevicePool {
  readonly provider: "simlock" | "eas";
  readonly requiresAccount: true;
  inventory(signal: AbortSignal): Promise<InventoryItem[]>;
  quote(deviceId: string, minutes: number, signal: AbortSignal): Promise<Quote>;
  reserve(requestId: string, approved: Quote, signal: AbortSignal): Promise<LeaseState>;
  status(requestId: string, signal: AbortSignal): Promise<LeaseState>;
  open(leaseId: string, taskId: string, signal: AbortSignal): Promise<RemoteView>;
  renew(leaseId: string, approved: Quote, signal: AbortSignal): Promise<LeaseState>;
  release(leaseId: string, signal: AbortSignal): Promise<LeaseState>;
}
