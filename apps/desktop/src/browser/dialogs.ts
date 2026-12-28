import { ServiceError } from "@olivercode/contracts";
import type { WebContents } from "electron";
// Only the isolated test view uses these fixed Page methods. Never hand a
// debugger handle or a command chosen by page/model to the transport.
export function dialogs(wc: WebContents) {
  const debug = wc.debugger;
  debug.attach();
  let current: string | undefined;
  let wake: (() => void) | undefined;
  const onMessage = (
    _event: Electron.Event,
    method: string,
    params: { type: string; message: string },
  ) => {
    if (method === "Page.javascriptDialogOpening") {
      if (!["alert", "confirm"].includes(params.type)) {
        void debug.sendCommand("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
        return;
      }
      current = params.type;
      wake?.();
    } else if (method === "Page.javascriptDialogClosed") current = undefined;
  };
  debug.on("message", onMessage);
  // Chromium creates the agent only when the first document commits. Starting
  // navigation must not wait for Page.enable on an empty WebContentsView.
  void debug.sendCommand("Page.enable").catch(() => {});
  return {
    get current() {
      return current;
    },
    async answer(accept: boolean) {
      if (!current) throw new ServiceError("preview_expired");
      await debug.sendCommand("Page.handleJavaScriptDialog", { accept });
      current = undefined;
    },
    async run<T>(job: () => Promise<T>) {
      if (current) return { dialog: current };
      try {
        const opened = new Promise<{ dialog: string | undefined }>((resolve) => {
          wake = () => resolve({ dialog: current });
        });
        return await Promise.race([job(), opened]);
      } finally {
        wake = undefined;
      }
    },
    dispose() {
      debug.removeListener("message", onMessage);
      if (!wc.isDestroyed() && debug.isAttached()) {
        if (current)
          void debug.sendCommand("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
        debug.detach();
      }
    },
  };
}
