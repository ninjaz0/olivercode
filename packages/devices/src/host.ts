import type { DeviceAction, DeviceCheck, DeviceInfo, DeviceSettings } from "@olivercode/contracts";
import { ServiceError } from "@olivercode/contracts";

export type Size = { width: number; height: number };
export type Connection = {
  screenshot(signal: AbortSignal): Promise<Buffer>;
  act(op: DeviceAction, size: Size | undefined, signal: AbortSignal): Promise<string | undefined>;
  powerOff?(signal: AbortSignal): Promise<void>;
  battery?(signal: AbortSignal): Promise<number>;
  foreground?(signal: AbortSignal): Promise<string>;
};
export type Target = {
  info: DeviceInfo;
  connect(gpu: DeviceSettings["gpu"], signal: AbortSignal): Promise<Connection>;
};
export type Discovery = { check: DeviceCheck; targets: Target[] };

export function sizeOf(png: Buffer): Size {
  const width = png.length >= 24 ? png.readUInt32BE(16) : 0;
  const height = png.length >= 24 ? png.readUInt32BE(20) : 0;
  if (
    !width ||
    !height ||
    width * height > 24_000_000 ||
    png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    png.toString("ascii", 12, 16) !== "IHDR" ||
    png.toString("ascii", png.length - 8, png.length - 4) !== "IEND"
  )
    throw new ServiceError("device_picture");
  return { width, height };
}
