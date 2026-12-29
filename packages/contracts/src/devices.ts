import { z } from "zod";
import { done, id, none, type ServiceDef } from "./service.ts";

export const DeviceSettings = z.strictObject({
  enabled: z.boolean().default(true),
  agent: z.boolean().default(true),
  gpu: z.enum(["auto", "host", "software"]).default("auto"),
  guided: z.boolean().default(false),
});
export type DeviceSettings = z.infer<typeof DeviceSettings>;

const coord = z.number().min(0).max(1);
const point = { x: coord, y: coord };
const app = id.max(255).regex(/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/);
export const gesture = [
  z.strictObject({ action: z.literal("tap"), ...point }),
  z.strictObject({
    action: z.literal("swipe"),
    ...point,
    toX: coord,
    toY: coord,
    ms: z.int().min(50).max(5000),
  }),
  z.strictObject({ action: z.literal("input"), text: id.max(2048).regex(/^[^\p{Cc}]+$/u) }),
  z.strictObject({
    action: z.literal("key"),
    key: z.enum([
      "back",
      "home",
      "recent",
      "enter",
      "delete",
      "up",
      "down",
      "left",
      "right",
      "tab",
    ]),
  }),
  z.strictObject({ action: z.literal("tree") }),
  z.strictObject({ action: z.literal("logs") }),
] as const;
export const DeviceAction = z.discriminatedUnion("action", [
  ...gesture,
  z.strictObject({ action: z.literal("rotate"), rotation: z.int().min(0).max(3) }),
  z.strictObject({ action: z.literal("fold"), folded: z.boolean() }),
  z.strictObject({ action: z.literal("theme"), dark: z.boolean() }),
  z.strictObject({ action: z.literal("font"), large: z.boolean() }),
  z.strictObject({
    action: z.literal("location"),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  z.strictObject({
    action: z.literal("permission"),
    app,
    permission: z.enum(["camera", "microphone", "location"]),
    grant: z.boolean(),
  }),
  z.strictObject({ action: z.literal("notify"), app, body: id.max(1000) }),
  z.strictObject({ action: z.literal("paste"), text: id.max(2048) }),
  z.strictObject({ action: z.literal("simulator") }),
]);
export type DeviceAction = z.infer<typeof DeviceAction>;
const feature = z.enum([
  ...DeviceAction.options.map((o) => o.shape.action.value),
  "power",
] as const);
export const DeviceInfo = z.strictObject({
  deviceId: id,
  name: id,
  platform: z.enum(["android", "ios"]),
  system: id,
  physical: z.boolean(),
  state: z.enum(["running", "off", "offline", "unauthorized"]),
  transport: z.enum(["virtual", "usb", "wireless"]),
  features: z.array(feature),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;
export const DeviceCheck = z.strictObject({
  sdk: id,
  adb: id.optional(),
  emulator: id.optional(),
  tools: z.boolean(),
  acceleration: z.enum(["available", "missing", "unknown"]),
  mac: z.boolean(),
  xcode: id.optional(),
  runtimes: z.array(id),
  devices: z.array(DeviceInfo),
  problems: z.array(z.enum(["adb", "emulator", "xcode", "runtime"])),
});
export type DeviceCheck = z.infer<typeof DeviceCheck>;
const scope = { taskId: id };
const session = { ...scope, sessionId: id };
export const DeviceSession = z.strictObject({
  ...session,
  device: DeviceInfo,
  agent: z.boolean(),
  controlled: z.boolean(),
});
export type DeviceSession = z.infer<typeof DeviceSession>;
export const DeviceFrame = z.strictObject({
  png: z
    .base64()
    .min(1)
    .max(32 * 1024 * 1024),
  width: z.int().positive(),
  height: z.int().positive(),
  battery: z.int().min(0).max(100).optional(),
});
export type DeviceFrame = z.infer<typeof DeviceFrame>;
export const DevicePrompt = z.strictObject({ ...scope, id, turnId: id, device: DeviceInfo });
export type DevicePrompt = z.infer<typeof DevicePrompt>;
export const DeviceCall = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("device_list"), args: none }),
  z.strictObject({ name: z.literal("device_open"), args: z.strictObject({ deviceId: id }) }),
  z.strictObject({ name: z.literal("device_screenshot"), args: z.strictObject({ sessionId: id }) }),
  z.strictObject({ name: z.literal("device_close"), args: z.strictObject({ sessionId: id }) }),
  z.strictObject({
    name: z.literal("device_act"),
    args: z.strictObject({ sessionId: id, operation: z.discriminatedUnion("action", gesture) }),
  }),
]);
export const DeviceRequest = z.strictObject({ ...scope, turnId: id, device: DeviceCall });
export type DeviceRequest = z.infer<typeof DeviceRequest>;
export const DeviceApi = {
  methods: {
    devicePending: {
      input: z.strictObject(scope),
      output: z.strictObject({ prompt: DevicePrompt.optional() }),
    },
    deviceAnswer: {
      input: z.strictObject({
        ...scope,
        turnId: id,
        id,
        decision: z.enum(["once", "task", "deny"]),
      }),
      output: done,
    },
    deviceCheck: { input: none, output: DeviceCheck },
    deviceSessions: { input: z.strictObject(scope), output: z.array(DeviceSession) },
    deviceOpen: { input: z.strictObject({ ...scope, deviceId: id }), output: DeviceSession },
    deviceFrame: { input: z.strictObject(session), output: DeviceFrame },
    deviceAct: {
      input: z.strictObject({ ...session, operation: DeviceAction }),
      output: z.strictObject({ text: z.string().optional() }),
    },
    deviceClose: {
      input: z.strictObject({
        ...session,
        powerOff: z.boolean().optional(),
        detach: z.boolean().optional(),
      }),
      output: done,
    },
    deviceAgent: { input: z.strictObject({ ...session, allow: z.boolean() }), output: done },
  },
  events: z.strictObject({ type: z.literal("device"), ...scope }),
} satisfies ServiceDef;
