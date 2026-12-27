// Count automatic attempts in a sliding window, even across short successful starts.
export function createRecovery(hooks: {
  start(): Promise<void>;
  recovered(): void;
  notify(signal: AbortSignal): Promise<void>;
  retry(limited: boolean): Promise<boolean>;
  quit(): void;
}) {
  let attempts: number[] = [];
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let notice: AbortController | undefined;
  let dialog: Promise<void> | undefined;
  let closed = false;

  function cancelNotice() {
    clearTimeout(timer);
    notice?.abort();
  }

  async function restart(manual = false) {
    if (closed) return;
    const current = ++generation;
    cancelNotice();
    const now = performance.now();
    attempts = manual ? [] : attempts.filter((at) => now - at < 60_000);
    const limited = attempts.length >= 3;
    if (!limited) {
      if (!manual) attempts.push(now);
      try {
        await hooks.start();
        if (closed || current !== generation) return;
        hooks.recovered();
        timer = setTimeout(() => {
          if (dialog || closed || current !== generation) return;
          notice = new AbortController();
          dialog = hooks
            .notify(notice.signal)
            .catch(() => {})
            .finally(() => {
              dialog = undefined;
              notice = undefined;
            });
        }, 500);
        return;
      } catch {
        // The next attempt after a failed start always requires user input.
      }
    }
    await dialog;
    if (closed || current !== generation) return;
    const retry = await hooks.retry(limited);
    if (closed || current !== generation) return;
    if (retry) void restart(true);
    else hooks.quit();
  }
  return {
    crashed: () => void restart(),
    close() {
      closed = true;
      cancelNotice();
    },
  };
}
