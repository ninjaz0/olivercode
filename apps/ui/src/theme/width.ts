import { useRoute } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";

export function usePanelWidth() {
  const {
    settings: { appearance },
  } = useSettings();
  const route = useRoute();
  const key =
    appearance?.sharedWidth === false && route.page === "task"
      ? `panel-width:${route.taskId}`
      : undefined;
  const wide = appearance?.previewWidth === "wide";
  function read(detail: boolean) {
    if (!key) return;
    try {
      const width = Number(localStorage.getItem(key + (detail ? ":open" : ":summary")));
      return width >= 280 && width <= 2000 ? width : undefined;
    } catch {
      return;
    }
  }
  function write(detail: boolean, width: number) {
    if (!key) return;
    localStorage.setItem(key + (detail ? ":open" : ":summary"), String(width));
  }
  return { local: !!key, wide, read, write };
}
