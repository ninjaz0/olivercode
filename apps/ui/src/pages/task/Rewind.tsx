import type { Task } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp } from "../../app/store.ts";
import { useAction } from "../../composer/actions.ts";
import { draftFor } from "../../composer/draft.ts";
import { issue } from "../../composer/model.ts";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { PathLabel } from "./PathLabel.tsx";
import { t } from "./text.ts";
import type { Message } from "./timeline.ts";

export function Rewind({ task, entry, close }: { task: Task; entry: Message; close: () => void }) {
  const client = useClient();
  const { pending, run } = useAction();
  const unavailable = useApp((s) => {
    const turns = s.details.get(task.taskId)?.turns ?? [];
    const start = turns.findIndex((turn) => turn.turnId === entry.turnId);
    return turns.slice(Math.max(0, start)).some((turn) => turn.noBackup);
  });
  const [missing, setMissing] = useState(false);
  const [mixed, setMixed] = useState(false);
  const [conflicts, setConflicts] = useState<string[]>();
  function send(files: boolean) {
    void run(async () => {
      try {
        const r = await issue(client.engine, {
          type: "rewind",
          taskId: task.taskId,
          entryId: entry.entryId,
          files,
          overwrite: files ? conflicts : undefined,
          confirmMixedChanges: files && mixed,
        });
        if (r.status === "conflict") {
          if (!r.conflicts?.length) throw new Error("conflict");
          setConflicts(r.conflicts);
          return;
        }
        if (r.status !== "done") throw new Error("not_done");
        draftFor(client, task.taskId).replace(entry.text, entry.attachments);
        close();
      } catch (error) {
        if (error instanceof Error && error.message.includes("snapshots_unavailable"))
          setMissing(true);
        else if (
          error instanceof Error &&
          error.message.includes("mixed_changes_confirmation_required")
        )
          setMixed(true);
        else throw error;
      }
    });
  }
  return (
    <Sheet
      label={t.rewind}
      onClose={() => {
        if (!pending) close();
      }}
    >
      <span className="av lg">
        <Icon name="undo" size="l" />
      </span>
      <h3>{t.rewindTitle}</h3>
      <p>{t.rewindText}</p>
      {mixed && <div className="oc-warning am">{t.mixed}</div>}
      {conflicts && (
        <>
          <div className="oc-warning rd">{t.conflict}</div>
          <div className="path m oc-path">
            {conflicts.map((p) => (
              <div key={p}>
                <PathLabel full cwd={task.workDir} path={p} />
              </div>
            ))}
          </div>
        </>
      )}
      <div className="oc-rewind">
        {unavailable || missing ? (
          <p className="am">{t.noFilesRewind}</p>
        ) : (
          <Button
            kind={mixed || conflicts ? "danger" : "primary"}
            size="lg"
            disabled={pending}
            onClick={() => send(true)}
          >
            {pending && <Spinner />}
            {conflicts ? t.overwrite : mixed ? t.mixedConfirm : t.rewindFiles}
          </Button>
        )}
        <Button size="lg" disabled={pending} onClick={() => send(false)}>
          {t.rewindOnly}
        </Button>
        <Button kind="outline" size="lg" disabled={pending} onClick={close}>
          {t.cancel}
        </Button>
      </div>
    </Sheet>
  );
}
