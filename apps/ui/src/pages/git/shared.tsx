import type { AppClient, GitApi, Task } from "@olivercode/contracts";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { visiblePath } from "../../diff/display.ts";
import { Button, IconButton, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { problem, gitText as t } from "./text.ts";
import "./git.css";

export const short = (oid?: string) => oid?.slice(0, 8);
export const clean = visiblePath;
export function version({ planId, version }: { planId: string; version: string }) {
  return { planId, version };
}
export function useRead<T>(load: () => Promise<T>) {
  const [result, set] = useState<{
    load: typeof load;
    attempt: number;
    data?: T;
    error?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then(
      (data) => {
        if (active) set({ load, attempt, data });
      },
      (e) => {
        if (active) set({ load, attempt, error: problem(e) });
      },
    );
    return () => {
      active = false;
    };
  }, [load, attempt]);
  return {
    ...(result?.load === load && result.attempt === attempt ? result : {}),
    retry: () => setAttempt((n) => n + 1),
  };
}
const reading = new WeakMap<
  AppClient["git"],
  Map<string, ReturnType<AppClient["git"]["status"]>>
>();
export function useRepo(workDir: string, revision?: Task["state"]) {
  const { git } = useClient();
  const [tick, set] = useState(0);
  useEffect(() => {
    const reload = () => set((n) => n + 1);
    const off = git.subscribe((e) => {
      if (e.type === "changed") reload();
    });
    window.addEventListener("focus", reload);
    return () => {
      off();
      window.removeEventListener("focus", reload);
    };
  }, [git]);
  return useRead(
    useCallback(() => {
      const pending = reading.get(git) ?? new Map<string, ReturnType<AppClient["git"]["status"]>>();
      reading.set(git, pending);
      const key = JSON.stringify([workDir, revision, tick]);
      const request =
        pending.get(key) ?? git.status({ workDir }).finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    }, [git, workDir, revision, tick]),
  );
}
type Progress = Extract<ReturnType<typeof GitApi.events.parse>, { type: "progress" }>;
export function useAction() {
  const { git } = useClient();
  const id = useRef<string>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<Progress>();
  const [stopping, setStopping] = useState(false);
  useEffect(
    () =>
      git.subscribe((e) => {
        if (e.type === "progress" && e.actionId === id.current) setProgress(e);
      }),
    [git],
  );
  async function run(work: (actionId: string) => Promise<void>) {
    if (id.current) return;
    const key = crypto.randomUUID();
    id.current = key;
    setBusy(true);
    setError(undefined);
    setProgress(undefined);
    setStopping(false);
    try {
      await work(key);
    } catch (e) {
      setError(problem(e));
    } finally {
      id.current = undefined;
      setBusy(false);
      setProgress(undefined);
      setStopping(false);
    }
  }
  const stop = () => {
    if (!id.current || stopping) return;
    setStopping(true);
    void git.cancel({ actionId: id.current }).catch((e) => {
      setError(problem(e));
      setStopping(false);
    });
  };
  const message = progress
    ? t.progress[progress.phase] + (progress.percent === undefined ? "" : ` ${progress.percent}%`)
    : t.waiting;
  return { run, stop, busy, error, setError, stopping, message: stopping ? t.stopping : message };
}
export function Pending({ error, retry }: { error?: string; retry?: () => void }) {
  return error ? (
    <div className="oc-git-notice am" role="alert">
      {error}
      {retry && (
        <Button size="sm" onClick={retry}>
          {t.retry}
        </Button>
      )}
    </div>
  ) : (
    <div className="oc-git-notice" role="status">
      <Spinner />
      {t.waiting}
    </div>
  );
}
export function Window({
  title,
  close,
  children,
  busy = false,
  stop,
  confirm,
  disabled,
  onConfirm,
  error,
  width = 520,
  info,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
  stop?: () => void;
  confirm?: string;
  disabled?: boolean;
  onConfirm?: () => void;
  error?: string;
  width?: number;
  info?: string;
}) {
  return (
    <Sheet
      label={title}
      className="oc-git"
      width={width}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="f">
        <h3 className="sp">{title}</h3>
        <IconButton icon="x" size="sm" label={t.close} disabled={busy} onClick={close} />
      </div>
      {children}
      {error && <Pending error={error} />}
      {busy && (
        <div className="oc-git-notice" role="status">
          <Spinner />
          {info ?? t.waiting}
        </div>
      )}
      <div className="bs">
        <Button size="lg" onClick={busy ? stop : close} disabled={busy && !stop}>
          {busy && stop ? t.stop : confirm ? t.cancel : t.close}
        </Button>
        {confirm && (
          <Button size="lg" kind="primary" disabled={busy || disabled} onClick={onConfirm}>
            {confirm}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
