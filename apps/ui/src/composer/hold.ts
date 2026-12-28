import { type MouseEvent, type PointerEvent, useEffect, useRef, useState } from "react";

export function useHold(enabled: boolean) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const armed = useRef(false);
  const [held, setHeld] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  function reset() {
    clearTimeout(timer.current);
    armed.current = false;
    setHeld(false);
  }
  return {
    held: enabled && held,
    take: () => {
      const reverse = enabled && armed.current;
      reset();
      return reverse;
    },
    events: {
      onPointerDown: (e: PointerEvent) => {
        reset();
        if (enabled && e.button === 0 && e.isPrimary)
          timer.current = setTimeout(() => {
            armed.current = true;
            setHeld(true);
          }, 450);
      },
      onPointerUp: () => clearTimeout(timer.current),
      onPointerLeave: reset,
      onPointerCancel: reset,
      onBlur: reset,
      onContextMenu: (e: MouseEvent) => {
        if (enabled) e.preventDefault();
      },
    },
  };
}
