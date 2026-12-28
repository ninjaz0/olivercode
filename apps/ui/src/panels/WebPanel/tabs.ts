import type { PreviewState } from "@olivercode/contracts";
export function changed(tabs: PreviewState[], next: PreviewState) {
  const current = tabs.find((t) => t.previewId === next.previewId);
  if (current && (current.revision ?? 0) > (next.revision ?? 0)) return tabs;
  if (next.phase === "closed") return tabs.filter((t) => t !== current);
  return current ? tabs.map((t) => (t === current ? next : t)) : [...tabs, next];
}
export const dimensions = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
};
export function hostName(raw: string) {
  try {
    return new URL(raw).host;
  } catch {
    return "";
  }
}
