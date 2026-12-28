import type { Task } from "@olivercode/contracts";
import { useState } from "react";
import { agentName } from "../../app/agents.ts";
import { folderName, toggle } from "../../app/list.ts";
import { Avatar } from "../../app/shared.tsx";
import { Button, Icon, LineCount, Segmented, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { type Review, selected, writeCount } from "./copies.ts";
import { PathLabel } from "./PathLabel.tsx";
import { visible } from "./schema.ts";
import { changeNames, skipNames, t, copyText as w } from "./text.ts";

function Choice({
  path,
  undo,
  overwrite,
  choose,
}: {
  path: string;
  undo: boolean;
  overwrite: boolean;
  choose: (value: boolean) => void;
}) {
  return (
    <div className="oc-conflict">
      <span className="am t12">{w.changedHere}</span>
      <span className="sp" />
      <Segmented
        label={visible(path)}
        size="sm"
        value={overwrite ? "replace" : "keep"}
        options={[
          { value: "keep", label: w.mine },
          { value: "replace", label: undo ? w.backup : w.theirs },
        ]}
        onChange={(v) => choose(v === "replace")}
      />
    </div>
  );
}
export function PutBack({
  review,
  busy,
  close,
  confirm,
}: {
  review: Review;
  busy: boolean;
  close: () => void;
  confirm: (paths: string[], overwrite: string[]) => void;
}) {
  const { action, task, preview, conflicts, selection } = review;
  const undo = action === "undo";
  const name = visible(folderName(task.projectDir));
  const files = preview.files.map((f) =>
    conflicts.includes(f.change.path) ? { ...f, conflict: true, same: false } : f,
  );
  const [excluded, exclude] = useState(
    () =>
      new Set(
        selection
          ? files.filter((f) => !selection.includes(f.change.path)).map((f) => f.change.path)
          : [],
      ),
  );
  const [overwrite, replace] = useState(new Set<string>());
  const choice = (path: string) => (
    <Choice
      path={path}
      undo={undo}
      overwrite={overwrite.has(path)}
      choose={(value) => {
        if (!busy && value !== overwrite.has(path)) replace(toggle(overwrite, path));
      }}
    />
  );
  const put = selected(files, excluded, overwrite);
  const n = writeCount(review, put.paths);
  return (
    <Sheet label={undo ? w.undo : w.put} width={460} onClose={close} className="oc-put">
      <Avatar icon="folder" large />
      <h3>{undo ? w.undoTitle(name) : w.title(name)}</h3>
      <p>{undo ? w.undoWhy : w.why}</p>
      {!undo && conflicts.length > 0 && <p role="alert">{w.lateConflict}</p>}
      <div className="oc-put-files">
        {undo
          ? conflicts.map((path) => (
              <div key={path}>
                <div className="pk">
                  <Icon name="file" size="s" />
                  <PathLabel path={path} full />
                </div>
                {choice(path)}
              </div>
            ))
          : files.map(({ change: c, conflict, same }, i) => {
              const group = (p?: string) =>
                task.workspace.kind === "copy"
                  ? task.workspace.repositories?.find((r) => p?.startsWith(`${r.path}/`))
                  : undefined;
              const repo = group(c.path);
              const on = !excluded.has(c.path);
              return (
                <div key={c.path}>
                  {repo && group(files[i - 1]?.change.path) !== repo && (
                    <b className="t12 k2">
                      <bdi>{repo.path}</bdi> · <bdi>{repo.root}</bdi>
                    </b>
                  )}
                  <label className="pk">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={on}
                      onChange={() => {
                        exclude(toggle(excluded, c.path));
                        if (overwrite.has(c.path)) replace(toggle(overwrite, c.path));
                      }}
                    />
                    <span className={on ? "cb y" : "cb"}>
                      <Icon name="check" />
                    </span>
                    <span className="oc-put-name">
                      {c.oldPath && (
                        <>
                          <PathLabel path={c.oldPath} full /> →{" "}
                        </>
                      )}
                      <PathLabel path={c.path} full />
                    </span>
                    <span className="sp" />
                    {same ? (
                      <span className="k3">{w.same}</span>
                    ) : (
                      <>
                        {(c.kind === "deleted" || (!c.additions && !c.deletions)) && (
                          <span className={c.kind === "deleted" ? "rd" : "k3"}>
                            {changeNames[c.kind]}
                          </span>
                        )}
                        <LineCount added={c.additions ?? 0} removed={c.deletions ?? 0} />
                      </>
                    )}
                  </label>
                  {conflict && on && choice(c.path)}
                </div>
              );
            })}
        {preview.skipped.map((s) => (
          <div className="pk am" key={s.path}>
            <PathLabel path={s.path} full />
            {w.skipped} · {skipNames[s.reason]}
          </div>
        ))}
      </div>
      <div className="bs">
        <Button size="lg" disabled={busy} onClick={close}>
          {t.cancel}
        </Button>
        <Button
          size="lg"
          kind="primary"
          disabled={busy || (undo ? overwrite.size !== conflicts.length : !n)}
          onClick={() => confirm(put.paths, undo ? [...overwrite] : put.overwrite)}
        >
          {busy && <Spinner />}
          {undo ? w.undo : n ? w.count(n) : w.short}
        </Button>
      </div>
    </Sheet>
  );
}

export interface Problem {
  title: string;
  message: string;
  remaining?: Task[];
  retry?: () => void;
}
export function CopyProblem({
  problem,
  busy,
  close,
}: {
  problem: Problem;
  busy: boolean;
  close: () => void;
}) {
  return (
    <Sheet label={problem.title} onClose={close} className="oc-put">
      <h3>{problem.title}</h3>
      <p role="alert">{problem.message}</p>
      {problem.remaining?.map((task) => (
        <div key={task.taskId} className="path">
          <bdi>
            {visible(agentName(task.agentId))} · {visible(task.title)}
          </bdi>
        </div>
      ))}
      <div className="bs">
        <Button size="lg" disabled={busy} onClick={close}>
          {t.close}
        </Button>
        {problem.retry && (
          <Button kind="primary" size="lg" disabled={busy} onClick={problem.retry}>
            {busy && <Spinner />}
            {w.retry}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
