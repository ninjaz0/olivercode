import { z } from "zod";

export const promptScheme = "olivercode";
export const Prompt = z.strictObject({
  text: z.string().min(1).max(8192),
  model: z.string().min(1).max(256).optional(),
  taskId: z.string().min(1).max(256).optional(),
});
export type Prompt = z.infer<typeof Prompt>;

// Preserve tabs, line breaks and joiners used by emoji or connected scripts.
// Direction overrides, hidden separators and control characters never become instructions.
export function cleanPrompt(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\p{Bidi_Control}\u00ad\u200b\u2060-\u2064\ufeff]/gu, (c) =>
      c === "\t" || c === "\n" ? c : "",
    );
}
function identifier(value: string | null) {
  if (!value || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value)) return;
  return value;
}
// The desktop's internal olivercode://app URL is unrelated. No pathname,
// fragment or extra parameter can grant access, select a folder or submit.
export function parsePrompt(raw: string): Prompt | undefined {
  if (raw.length > 30000 || !/^olivercode:\/\/prompt\/?\?/i.test(raw)) return;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  const params = url.searchParams;
  if (params.getAll("text").length !== 1) return;
  const text = cleanPrompt(params.get("text") ?? "");
  if (!text.trim() || text.length > 8192 || Array.from(text).length > 4096) return;
  return { text, model: identifier(params.get("model")), taskId: identifier(params.get("taskId")) };
}

export function promptUrl(input: Prompt) {
  const text = cleanPrompt(input.text);
  const params = new URLSearchParams({ text });
  const model = identifier(input.model ?? null),
    taskId = identifier(input.taskId ?? null);
  if (model) params.set("model", model);
  if (taskId) params.set("taskId", taskId);
  const url = `${promptScheme}://prompt?${params}`;
  if (!parsePrompt(url)) throw new Error("invalid_prompt");
  return url;
}

// A task link is navigation only: no text, path, command or model.
export function parseTaskUrl(raw: string) {
  if (raw.length > 3200 || !/^olivercode:\/\/task\/?\?id=[^&#]+$/iu.test(raw)) return;
  try {
    return identifier(new URL(raw).searchParams.get("id"));
  } catch {
    return;
  }
}
export function taskUrl(id: string) {
  if (!identifier(id)) throw new Error("invalid_task");
  return `${promptScheme}://task?id=${encodeURIComponent(id)}`;
}
