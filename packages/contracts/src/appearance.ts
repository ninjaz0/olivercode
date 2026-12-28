// No source path, extension code or arbitrary CSS value crosses the theme boundary.
import { z } from "zod";
import { done, type ServiceDef } from "./service.ts";

export const assetId = z.string().regex(/^[0-9a-f]{64}$/);
const themeId = z.union([z.enum(["default", "pine", "warm", "iris", "contrast"]), assetId]);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
export const syntaxKeys = ["kw", "str", "tag", "attr", "com", "fn"] as const;
export const terminalKeys = [
  "background",
  "foreground",
  "cursor",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;
export const ThemeFile = z.strictObject({
  version: z.literal(1),
  name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\p{Cc}\p{Bidi_Control}<>/\\]+$/u),
  mode: z.enum(["light", "dark"]),
  background: hex,
  foreground: hex,
  accent: hex,
  sidebar: hex.optional(),
  syntax: z.partialRecord(z.enum(syntaxKeys), hex).optional(),
  terminal: z.partialRecord(z.enum(terminalKeys), hex).optional(),
});
export type ThemeFile = z.infer<typeof ThemeFile>;
// Transfer only. A palette in the local library can never activate embedded rules.
const advancedSource = z.string().min(1).max(16384);
export const ThemeExport = ThemeFile.extend({ advancedCss: advancedSource.optional() });

const font = z.strictObject({
  family: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\p{L}\p{M}\p{N} ._-]+$/u)
    .optional(),
  size: z.int().min(11).max(20).optional(),
});
const selection = z.object({
  light: themeId.optional(),
  dark: themeId.optional(),
});
export const Appearance = selection.extend({
  previous: selection.extend({ mode: z.enum(["light", "dark", "system"]) }).optional(),
  library: z.array(assetId).max(64).optional(),
  contrast: z.enum(["normal", "high"]).optional(),
  transparency: z.enum(["normal", "less", "off"]).optional(),
  vision: z.enum(["normal", "protan", "deutan", "tritan", "mono"]).optional(),
  picture: assetId.optional(),
  fit: z.enum(["cover", "contain"]).optional(),
  opacity: z.int().min(0).max(100).optional(),
  css: assetId.optional(),
  advancedCss: assetId.optional(),
  styleMode: z.enum(["basic", "advanced"]).optional(),
  fonts: z.partialRecord(z.enum(["ui", "chat", "code", "terminal"]), font).optional(),
  smoothing: z.boolean().optional(),
  chatWidth: z.enum(["narrow", "normal", "wide"]).optional(),
  previewWidth: z.enum(["normal", "wide"]).optional(),
  sharedWidth: z.boolean().optional(),
  effort: z.enum(["text", "icon"]).optional(),
  details: z
    .array(z.enum(["steps", "changes", "helpers", "terminal"]))
    .max(4)
    .optional(),
  math: z.boolean().optional(),
});
export type Appearance = z.infer<typeof Appearance>;

export const KeyMap = z
  .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/), z.string().min(1).max(64).nullable())
  .refine((v) => Object.keys(v).length <= 256);
export type KeyMap = z.infer<typeof KeyMap>;
export const ShortcutFile = z.strictObject({
  version: z.literal(1),
  platform: z.enum(["win", "mac"]),
  bindings: KeyMap,
});
export const SoundEvent = z.enum(["finished", "waiting", "failed"]);
export type SoundEvent = z.infer<typeof SoundEvent>;
const tone = z.union([z.enum(["bell", "drop", "tap", "off"]), assetId]);
export const Sounds = z.object({
  finished: tone.optional(),
  waiting: tone.optional(),
  failed: tone.optional(),
  volume: z.int().min(0).max(100).optional(),
  foreground: z.boolean().optional(),
});

// Pictures are re-encoded JPEGs. Audio is mono PCM16 at 24 kHz, at most three seconds.
export const AppearanceAsset = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("theme"), value: ThemeFile }),
  z.strictObject({ kind: z.literal("advanced"), value: advancedSource }),
  z.strictObject({ kind: z.literal("css"), value: z.string().max(8192) }),
  z.strictObject({
    kind: z.literal("picture"),
    value: z
      .string()
      .min(4)
      .max(4 * 1024 * 1024)
      .startsWith("/9j/")
      .pipe(z.base64()),
  }),
  z.strictObject({
    kind: z.literal("sound"),
    value: z.string().min(4).max(192000).pipe(z.base64()),
  }),
]);
export type AppearanceAsset = z.infer<typeof AppearanceAsset>;
const reference = z.strictObject({ id: assetId });
export const AppearanceApi = {
  methods: {
    put: { input: AppearanceAsset, output: reference },
    get: { input: reference, output: AppearanceAsset.nullable() },
    // Never remove a file still referenced by committed settings.
    release: { input: reference, output: done },
  },
  events: z.never(),
} satisfies ServiceDef;
