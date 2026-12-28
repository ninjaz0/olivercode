import type { CopyRestore, Task } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { issue } from "../../composer/model.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { copyError } from "./copies.ts";
import { visible } from "./schema.ts";
import { t, copyText as w } from "./text.ts";

export function RestoreCopy({ task, disabled }: { task: Task; disabled: boolean }) {
  const { engine } = useClient();
  const toast = useToast();
  const [preview, show] = useState<CopyRestore>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const taskId = task.taskId;
  async function read() {
    const r = await engine.request({ type: "restore_copy_preview", taskId });
    if (r.type !== "restore_copy_preview") throw new Error("invalid_response");
    show(r);
  }
  async function act(restore = false, fresh = false) {
    if (busy) return;
    report("");
    setBusy(true);
    try {
      if (!restore || !preview) return await read();
      const result = await issue(engine, {
        type: "restore_copy",
        taskId,
        version: preview.version,
        fresh,
      });
      if (result.status !== "done") throw new Error("changed");
      show(undefined);
      toast(w.restoredCopy);
    } catch (error) {
      if (!preview) toast(copyError(error));
      else {
        report(
          error instanceof Error && error.message === "copy_failed"
            ? w.restoreFailed
            : copyError(error),
        );
        await read().catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  }
  const close = () => {
    if (!busy) show(undefined);
  };
  return (
    <>
      <Button size="sm" disabled={disabled || busy} onClick={() => void act()}>
        {busy && <Spinner />}
        {w.inspect}
      </Button>
      {preview && (
        <Sheet label={w.restoreTitle} onClose={close} className="oc-put">
          <h3>{w.restoreTitle}</h3>
          <p>{w.restoreReason[preview.cause]}</p>
          {preview.stage && <p>{w.stages[preview.stage]}</p>}
          <div className="path m">{visible(preview.path)}</div>
          {preview.action === "snapshot" && (
            <>
              <p>
                {w.restoreInfo(
                  preview.files,
                  preview.savedAt ? new Date(preview.savedAt).toLocaleString("zh-CN") : w.latest,
                )}
              </p>
              {!!preview.skipped.length && (
                <details>
                  <summary>{w.omitted}</summary>
                  <div className="oc-put-files">
                    {preview.skipped.map((path) => (
                      <div key={path} className="pk">
                        {visible(path)}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
          {preview.action === "none" && ["lost", "removed"].includes(preview.cause) && (
            <p>{w.notSaved}</p>
          )}
          {preview.tasks > 1 && <p>{w.restoreShared(preview.tasks)}</p>}
          {error && <p role="alert">{error}</p>}
          {preview.stage && preview.action === "snapshot" && (
            <Button disabled={busy} onClick={() => void act(true, true)}>
              {w.restoreElsewhere}
            </Button>
          )}
          <div className="bs">
            <Button disabled={busy} onClick={close}>
              {t.close}
            </Button>
            <Button
              kind="primary"
              disabled={busy}
              onClick={() => void act(preview.action !== "none")}
            >
              {busy && <Spinner />}
              {preview.action === "none"
                ? w.retry
                : preview.action === "reconnect"
                  ? w.reconnect
                  : preview.stage
                    ? w.resume
                    : w.restoreFiles}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
