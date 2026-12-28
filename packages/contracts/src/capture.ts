import { z } from "zod";
import { done, id } from "./service.ts";

export const CaptureSettings = z.strictObject({
  enabled: z.boolean().default(false),
  includeText: z.boolean().default(false),
  twice: z.enum(["off", "Shift", "Control", "Alt"]).default("off"),
  sound: z.boolean().default(true),
  tone: z.enum(["tap", "drop", "bell"]).default("tap"),
  flash: z.boolean().default(true),
  animate: z.boolean().default(true),
});
export type CaptureSettings = z.infer<typeof CaptureSettings>;

// Only the main app window can obtain a single-use choice. No file path or native handle.
const ticket = z.strictObject({ requestId: z.uuid() });
const png = z.base64().min(1).max(14_000_000);
export const CaptureMethods = {
  captureList: {
    input: ticket,
    output: z.strictObject({
      windows: z.array(z.strictObject({ id, title: z.string() })),
      // A portal can pick and supply one frame in the same operation.
      image: png.optional(),
    }),
  },
  captureChoose: {
    input: ticket.extend({ id }),
    output: z.strictObject({ image: png.optional() }),
  },
  captureText: {
    input: ticket.extend({ image: png }),
    output: z.strictObject({ text: z.string().max(16000) }),
  },
  captureCancel: { input: ticket, output: done },
};
