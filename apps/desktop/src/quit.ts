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
  let rechecking = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clearProbe() {
    rechecking = false;
    clearTimeout(timer);
  }
  function finish() {
    if (state === "closing") return;
    clearProbe();
    state = "closing";
    hooks.finish();
  }
  async function fallback() {
    if (state !== "requested") return;
    clearProbe();
    state = "native";
    const confirmed = await hooks.askSystem().catch(() => false);
    if (state !== "native") return;
    if (confirmed) finish();
    else state = "idle";
  }
  function waitForPage() {
    state = "requested";
    timer = setTimeout(fallback, 4000);
  }
  function request() {
    if (state === "closing" || state === "native") return;
    // The user may have dismissed the sheet before its report reaches us.
    // Recheck the page without giving a second owner permission to ask.
    if (state === "sheet" || state === "ui" || rechecking) {
      rechecking = true;
      hooks.probe(++attempt);
      return;
    }
    // A subscribed renderer may still be waiting for its first task list.
    // The host already knows whether there is work or a draft to protect.
    if (!hooks.needsConfirmation()) return finish();
    if (state !== "idle") return;
    const id = ++attempt;
    waitForPage();
    if (!hooks.canAskUI()) return void fallback();
    hooks.probe(id);
  }
  return {
    request,
    fallback,
    ready(id: number, showing = false) {
      if ((state !== "requested" && !rechecking) || id !== attempt) return;
      clearProbe();
      if (showing) {
        // A newer dismissal can arrive before the reply that saw this sheet.
        state = state === "requested" ? "idle" : "sheet";
        return;
      }
      if (!hooks.needsConfirmation()) return finish();
      state = "requested";
      if (!hooks.canAskUI()) return void fallback();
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
      else if (!visible && state === "sheet") {
        // Only now is it safe to arm native fallback for a newer request.
        if (rechecking) waitForPage();
        else state = "idle";
      }
    },
    fromUI() {
      if (state === "ui" || state === "sheet") finish();
      else request();
    },
    pending: () => state !== "idle",
    shutdown: finish,
  };
}
