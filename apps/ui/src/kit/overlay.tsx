// Menus, dialogs and short messages. One place decides stacking, focus and Esc.
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx.ts";

// Topmost first. Esc only reaches the newest open layer.
const layers: (() => void)[] = [];
if (typeof window !== "undefined")
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || e.isComposing || !layers.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      layers.at(-1)?.();
    },
    true,
  );
export const hasLayer = () => layers.length > 0;
function useLayer(box: RefObject<HTMLElement | null>, onClose: () => void, trap: boolean) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const me = () => close.current();
    layers.push(me);
    const el = box.current;
    if (el && !el.contains(document.activeElement))
      (el.querySelector<HTMLElement>("[autofocus],input,textarea") ?? el).focus({
        preventScroll: true,
      });
    const tab = (e: KeyboardEvent) => {
      if (!trap || e.key !== "Tab" || !el) return;
      const all = [
        ...el.querySelectorAll<HTMLElement>("button,input,textarea,select,[tabindex='0']"),
      ].filter((x) => !x.hasAttribute("disabled") && x.getClientRects().length);
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (!all.length || document.activeElement !== edge) return;
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    };
    el?.addEventListener("keydown", tab);
    return () => {
      layers.splice(layers.indexOf(me), 1);
      el?.removeEventListener("keydown", tab);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [box, trap]);
}
export type Anchor = { left: number; top: number; right: number; bottom: number };
export function Popover({
  anchor,
  width,
  align = "start",
  onClose,
  label,
  children,
}: {
  anchor: Anchor;
  width: number;
  align?: "start" | "end";
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayer(box, onClose, false);
  const [place, setPlace] = useState<{ left: number; top: number; origin: string }>();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const put = () => {
      const h = el.offsetHeight;
      const wanted = align === "end" ? anchor.right - width : anchor.left;
      const left = Math.max(8, Math.min(wanted, innerWidth - width - 8));
      const below = anchor.bottom + 6 + h <= innerHeight - 8;
      const up = !below && anchor.top > innerHeight - anchor.bottom;
      const top = Math.max(
        8,
        up ? anchor.top - 6 - h : Math.min(anchor.bottom + 6, innerHeight - h - 8),
      );
      setPlace({ left, top, origin: `${anchor.left - left + 14}px ${up ? "100%" : "0"}` });
    };
    put();
    const watch = new ResizeObserver(put);
    watch.observe(el);
    return () => watch.disconnect();
  }, [anchor, width, align]);
  return createPortal(
    <div className="ly">
      <div className="shade" onPointerDown={onClose} aria-hidden="true" />
      <div
        ref={box}
        className="pop"
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        style={{
          width,
          left: place?.left ?? 0,
          top: place?.top ?? 0,
          visibility: place ? undefined : "hidden",
          transformOrigin: place?.origin,
          maxHeight: "calc(100% - 16px)",
          overflow: "auto",
        }}
      >
        {children}
      </div>
    </div>,
    document.querySelector(".win") ?? document.body,
  );
}
export function Sheet({
  label,
  quit,
  width,
  onClose,
  children,
  className,
}: {
  label: string;
  quit?: boolean;
  width?: number;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayer(box, onClose, true);
  return createPortal(
    <div className="ly">
      <div className="shade dim" onPointerDown={onClose} aria-hidden="true" />
      <div
        ref={box}
        className={cx("sheet", className)}
        role="dialog"
        data-oc-quit={quit ? "" : undefined}
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ width }}
      >
        {children}
      </div>
    </div>,
    document.querySelector(".win") ?? document.body,
  );
}
type Message = { text: string; action?: { label: string; run: () => void } };
const Toasts = createContext<(message: Message | string) => void>(() => {});
export const useToast = () => useContext(Toasts);
export function ToastHost({ children }: { children: ReactNode }) {
  const [now, setNow] = useState<Message & { key: number }>();
  const show = useCallback(
    (m: Message | string) =>
      setNow({ ...(typeof m === "string" ? { text: m } : m), key: Date.now() }),
    [],
  );
  useEffect(() => {
    if (!now) return;
    const t = setTimeout(() => setNow(undefined), now.action ? 6000 : 2000);
    return () => clearTimeout(t);
  }, [now]);
  const body = useMemo(
    () =>
      now && (
        <div className="ly">
          <div className={cx("toast", !now.action && "x")} role="status" key={now.key}>
            <span className="el">{now.text}</span>
            {now.action && (
              <button
                type="button"
                onClick={() => {
                  now.action?.run();
                  setNow(undefined);
                }}
              >
                {now.action.label}
              </button>
            )}
          </div>
        </div>
      ),
    [now],
  );
  return (
    <Toasts.Provider value={show}>
      {/* A native preview always paints above DOM content. Keep both kinds
          of toast in the remaining space, including after panel resizes. */}
      <style>{`
        .win:has(.web-panel) > .ly:has(> .toast) { right: var(--rw); }
        .win:has(.web-panel) .toast { max-width: calc(100% - 24px); }
        .win:has(.web-panel) .toast button { flex-shrink: 0; }
      `}</style>
      {children}
      {body}
    </Toasts.Provider>
  );
}
export const anchorOf = (el: Element): Anchor => {
  const { left, top, right, bottom } = el.getBoundingClientRect();
  return { left, top, right, bottom };
};
