import { useEffect, useRef } from "react";
import type { WorkspaceCommand } from "../../shortcuts/navigation.ts";

export type TabKeys = { reopen(): boolean; cycle(reverse: boolean): boolean };
const selector = ".win > :is(.hd,.oc-tabs,.side,main,.right)";
const visible = (el: HTMLElement) =>
  el.getClientRects().length > 0 &&
  !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
  getComputedStyle(el).visibility === "visible";

// The last element belongs to the live region. Never transfer a focus target
// from a previous task, a dialog or a panel that has since been hidden.
export function useWorkspaceNavigation() {
  const tabs = useRef<TabKeys>(null);
  const memory = useRef(new WeakMap<HTMLElement, HTMLElement>());
  useEffect(() => {
    function remember(event: FocusEvent) {
      if (!(event.target instanceof HTMLElement)) return;
      const region = event.target.closest<HTMLElement>(selector);
      if (region && region !== event.target) memory.current.set(region, event.target);
    }
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);
  function takeOver(command: WorkspaceCommand) {
    if (command === "previous" || command === "next")
      return tabs.current?.cycle(command === "previous") ?? false;
    const regions = [...document.querySelectorAll<HTMLElement>(selector)].filter(visible);
    const i = regions.findIndex((r) => r.contains(document.activeElement));
    const region =
      regions[
        command === "reverse" ? (i <= 0 ? regions.length - 1 : i - 1) : (i + 1) % regions.length
      ];
    if (!region) return false;
    const last = memory.current.get(region);
    const target =
      last && region.contains(last) && !last.matches(":disabled") && visible(last)
        ? last
        : [
            ...region.querySelectorAll<HTMLElement>(
              'button:enabled:not([tabindex="-1"]),input:enabled,textarea:enabled,select:enabled,[tabindex="0"],[contenteditable="true"]',
            ),
          ].find(visible);
    if (target) target.focus();
    else {
      region.tabIndex = -1;
      region.focus();
    }
    return true;
  }
  return { tabs, takeOver };
}
