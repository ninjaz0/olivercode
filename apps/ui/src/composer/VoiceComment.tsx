import type { RefObject } from "react";
import { useVoice } from "./Voice.tsx";

// Use a distinct id for each review line or web annotation, even if React reuses the editor.
export function VoiceComment({
  id,
  editor,
  onChange,
  disabled,
  composing,
  projectDir,
}: {
  id: string;
  editor: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  onChange: (value: string) => void;
  disabled?: boolean;
  composing?: boolean;
  projectDir?: string;
}) {
  const voice = useVoice({
    scopeId: id,
    disabled,
    composing,
    projectDir,
    onText(text) {
      const field = editor.current;
      if (!field || field.readOnly || field.disabled) return;
      const at =
        (field.selectionDirection === "backward" ? field.selectionStart : field.selectionEnd) ??
        field.value.length;
      if (field instanceof HTMLInputElement) text = text.replace(/[\r\n]+/g, " ");
      const value = field.value.slice(0, at) + text + field.value.slice(at);
      onChange(value);
      requestAnimationFrame(() => {
        if (field !== editor.current || field.value !== value) return;
        field.focus();
        field.setSelectionRange(at + text.length, at + text.length);
      });
    },
  });
  return voice.active ? voice.bar : voice.button;
}
