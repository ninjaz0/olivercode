// A delayed renderer must never receive a quit event once native confirmation
// has won. Probe its readiness first, then grant exactly one owner per request.
export function createQuitFlow(hooks: {
  needsConfirmation(): boolean;
  canAskUI(): boolean;
  probe(id: number): void;
  askUI(): void;
  askSystem(): Promise<boolean>;
  finish(): void;
}) {
  let state: "idle" | "requested" | "ui" | "sheet" | "native" | "closing" = "idle";
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function finish() {
    if (state === "closing") return;
    clearTimeout(timer);
    state = "closing";
    hooks.finish();
  }
  async function fallback() {
    if (state !== "requested") return;
    clearTimeout(timer);
    state = "native";
    const confirmed = await hooks.askSystem().catch(() => false);
    if (state !== "native") return;
    if (confirmed) finish();
    else state = "idle";
  }
  function request() {
    // A subscribed renderer may still be waiting for its first task list.
    // The host already knows whether there is work or a draft to protect.
    if (state === "closing" || state === "native" || state === "sheet") return;
    if (!hooks.needsConfirmation()) return finish();
    // React can decline a request during another operation. A subsequent
    // explicit request may retry the same owner until a sheet actually opens.
    if (state === "ui" && hooks.canAskUI()) return hooks.askUI();
    if (state !== "idle") return;
    const id = ++attempt;
    state = "requested";
    if (!hooks.canAskUI()) {
      void fallback();
      return;
    }
    timer = setTimeout(fallback, 4000);
    hooks.probe(id);
  }
  return {
    request,
    fallback,
    ready(id: number) {
      if (state !== "requested" || id !== attempt) return;
      if (!hooks.needsConfirmation()) return finish();
      if (!hooks.canAskUI()) return void fallback();
      clearTimeout(timer);
      state = "ui";
      hooks.askUI();
    },
    lost() {
      // Only destruction of this document also destroys an already granted sheet.
      if (state === "sheet" || state === "ui") state = "requested";
      return fallback();
    },
    sheet(visible: boolean) {
      if (visible && state === "ui") state = "sheet";
      else if (!visible && state === "sheet") state = "idle";
    },
    fromUI() {
      if (state === "ui" || state === "sheet") finish();
      else request();
    },
    pending: () => state !== "idle",
    shutdown: finish,
  };
}
