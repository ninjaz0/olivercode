// Internal to the focused OliverCode window. Never register a system-wide hotkey.
export const rescueCode = "F8";
export const rescueChord = `Ctrl+Shift+${rescueCode}`;
export function isRescue(input: {
  type: string;
  code: string;
  control: boolean;
  shift: boolean;
  meta: boolean;
  alt: boolean;
  isComposing?: boolean;
  isAutoRepeat?: boolean;
}) {
  return (
    input.type === "keyDown" &&
    input.code === rescueCode &&
    input.control &&
    input.shift &&
    !input.meta &&
    !input.alt &&
    !input.isComposing &&
    !input.isAutoRepeat
  );
}
