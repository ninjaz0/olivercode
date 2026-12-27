// Native close, tray and keyboard requests share one pending confirmation.
// The UI can take as long as it needs after its quit sheet is visible.
export function createQuitFlow(hooks: {
  canAskUI(): boolean;
  askUI(): void;
  askSystem(): Promise<boolean>;
  finish(): void;
}) {
  let state: "idle" | "requested" | "sheet" | "native" | "closing" = "idle";
  let timer: ReturnType<typeof setTimeout> | undefined;
  function finish() {
    if (state === "closing") return;
    clearTimeout(timer);
    state = "closing";
    hooks.finish();
  }
  async function fallback() {
    if (state !== "requested" && state !== "sheet") return;
    clearTimeout(timer);
    state = "native";
    const confirmed = await hooks.askSystem().catch(() => false);
    if (state !== "native") return;
    if (confirmed) finish();
    else state = "idle";
  }
  function request() {
    if (state !== "idle") return;
    state = "requested";
    if (!hooks.canAskUI()) {
      void fallback();
      return;
    }
    timer = setTimeout(fallback, 1000);
    hooks.askUI();
  }
  return {
    request,
    fallback,
    sheet(visible: boolean) {
      if (visible && state === "requested") {
        clearTimeout(timer);
        state = "sheet";
      } else if (!visible && state === "sheet") state = "idle";
    },
    fromUI() {
      if (state === "requested" || state === "sheet") finish();
      else request();
    },
    shutdown: finish,
  };
}
