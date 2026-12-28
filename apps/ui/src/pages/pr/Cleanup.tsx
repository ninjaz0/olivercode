import type { ForgeDetail, Task } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { useApp } from "../../app/store.ts";
import { Button } from "../../kit/basic.tsx";
import { copyError } from "../task/copies.ts";
import { Dialog, useAction } from "./shared.tsx";

export function Cleanup({ task, d }: { task?: Task; d: ForgeDetail }) {
  const [show, set] = useState(false);
  const [reason, explain] = useState("");
  const { engine, git } = useClient();
  const { busy, run } = useAction();
  const shared = useApp(
    (s) =>
      !!task &&
      [...s.tasks.values()].some(
        (t) => t.workDir === task.workDir && t.taskId !== task.taskId && !t.sideOf,
      ),
  );
  if (
    d.state !== "merged" ||
    task?.workspace.kind !== "copy" ||
    task.workspace.state !== "ready" ||
    shared
  )
    return null;
  const close = () => set(false);
  const remove = () =>
    void run(async () => {
      try {
        const s = await git.status({ workDir: task.workDir });
        if (s.kind !== "git" || s.dirty || s.head !== d.head) {
          explain("副本有改动或版本与合并时不一致，请先核对文件。");
          return;
        }
        await command(engine, { type: "remove_copy", taskId: task.taskId });
        close();
      } catch (e) {
        explain(copyError(e));
      }
    });
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          set(true);
          explain("");
        }}
      >
        清理副本
      </Button>
      {show && (
        <Dialog label="清理已合并的副本" close={close} busy={busy}>
          <p>将删除这个副本，保留原文件夹和任务记录。</p>
          <p className="path m">{task.workDir}</p>
          {reason && <p className="am">{reason}</p>}
          <div className="bs">
            <Button disabled={busy} onClick={close}>
              取消
            </Button>
            <Button kind="danger" disabled={busy} onClick={remove}>
              清理副本
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
