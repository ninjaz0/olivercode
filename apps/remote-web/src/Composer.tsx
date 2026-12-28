import { useEffect, useRef, useState } from "react";
import type { RemoteTask } from "../../../packages/contracts/src/remote.ts";
import { Button, Icon, IconButton } from "../../ui/src/kit/basic.tsx";
import { phone, usePhone } from "./phone.ts";
import { remoteUUID } from "./platform.ts";
import { blank, type Draft, sensitive } from "./session.ts";
import { permissionLabels, words as w } from "./text.ts";

const modes = ["ask", "edit", "auto", "all"] as const;
function Photo({ file, remove }: { file: File; remove: () => void }) {
  const [url, set] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <span className="thumb">
      {url && <img src={url} alt={w.picture} />}
      <IconButton icon="x" label={w.remove} onClick={remove} />
    </span>
  );
}
export function Composer({ task }: { task?: RemoteTask }) {
  const { busy, pending, drafts, cache, upload, online } = usePhone();
  const name = task?.taskId ?? "new";
  const draft = drafts.get(name) ?? blank();
  const projects = cache?.projects;
  const project =
    projects?.find(
      (p) => p.projectId === (draft.projectId ?? localStorage.getItem("oc-project")),
    ) ?? (!draft.projectId ? projects?.[0] : undefined);
  const agent = project?.agents.find((a) => a.agentId === draft.agentId) ?? project?.agents[0];
  const limit = cache?.grant.ceiling ?? "ask";
  const choices = modes.filter(
    (p) => (p === "ask" || limit === "all" || limit === p) && (p !== "auto" || agent?.auto),
  );
  const permission =
    task?.permission ??
    (draft.permission && choices.includes(draft.permission) ? draft.permission : "ask");
  const working = task?.state === "running" || task?.state === "queued";
  const [insert, order] = useState(false);
  const [menu, show] = useState(false);
  const timer = useRef<number>(undefined);
  const long = useRef(false);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const images = phone.has("upload");
  const canSteer = working && task?.state === "running" && !draft.text.trim().startsWith("/");
  const blocked = busy || !!pending || !draft.text.trim() || (!task && (!project || !agent));
  const update = (patch: Partial<Draft>) =>
    phone.draft(name, { ...draft, ...patch, revision: remoteUUID() });
  function send(invert = false) {
    if (blocked || composing.current) return;
    if (sensitive(draft.text) && !confirm(w.warn)) return;
    const base = { commandId: remoteUUID(), text: draft.text };
    if (task)
      void phone.write(
        {
          ...base,
          type: "send",
          taskId: task.taskId,
          turnId: task.turnId,
          expectedPermission: task.permission,
          when: working ? (canSteer && insert !== invert ? "steer" : "next_turn") : undefined,
        },
        name,
      );
    else if (project && agent) {
      localStorage.setItem("oc-project", project.projectId);
      void phone.write(
        {
          ...base,
          type: "create",
          projectId: project.projectId,
          agentId: agent.agentId,
          permission,
        },
        name,
      );
    }
  }
  const add = (list: FileList | null) => {
    if (list) phone.attach(name, Array.from(list));
    show(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!task && projects?.length === 0) return <p className="empty">{w.noProjects}</p>;
  return (
    <section
      aria-label={task ? w.continue : w.new}
      className={task ? "composer" : "composer create"}
      onDragOver={(e) => {
        if (images) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (images) add(e.dataTransfer.files);
      }}
    >
      {!task && (
        <div className="choices">
          <label>
            {w.project}
            <select
              aria-label={w.project}
              value={project?.projectId ?? ""}
              onChange={(e) => update({ projectId: e.target.value, agentId: undefined })}
            >
              {!project && (
                <option value="" disabled>
                  {projects ? w.choose : w.loading}
                </option>
              )}
              {projects?.map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  {p.name}
                  {projects.filter((x) => x.name === p.name).length > 1
                    ? ` · ${p.projectId.slice(-4)}`
                    : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            {w.agent}
            <select
              aria-label={w.agent}
              value={agent?.agentId ?? ""}
              onChange={(e) => update({ agentId: e.target.value })}
            >
              {project?.agents.map((a) => (
                <option key={a.agentId} value={a.agentId}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {w.permission}
            <select
              aria-label={w.permission}
              value={permission}
              onChange={(e) => update({ permission: choices.find((p) => p === e.target.value) })}
            >
              {choices.map((p) => (
                <option key={p} value={p}>
                  {permissionLabels[p][0]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="composeBox">
        {sensitive(draft.text) && <small role="status">{w.temporaryDraft}</small>}
        {draft.photos.length > 0 && (
          <div className="photos">
            {draft.photos.map(({ id, file }) => (
              <Photo
                key={id}
                file={file}
                remove={() => update({ photos: draft.photos.filter((p) => p.id !== id) })}
              />
            ))}
          </div>
        )}
        <textarea
          rows={task ? 2 : 6}
          aria-label={task ? w.continue : w.ask}
          placeholder={task ? w.continue : w.ask}
          value={draft.text}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              (e.ctrlKey || e.metaKey) &&
              !e.nativeEvent.isComposing &&
              !composing.current
            ) {
              e.preventDefault();
              send(e.shiftKey);
            }
          }}
          onPaste={(e) => {
            if (images && e.clipboardData.files.length) {
              e.preventDefault();
              add(e.clipboardData.files);
            }
          }}
          onChange={(e) => update({ text: e.target.value })}
        />
        <div className="toolbar">
          {images && (
            <>
              <input
                hidden
                type="file"
                ref={camera}
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  add(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                hidden
                type="file"
                ref={gallery}
                multiple
                accept="image/jpeg,image/png,image/gif,image/webp"
                onChange={(e) => {
                  add(e.target.files);
                  e.target.value = "";
                }}
              />
              <IconButton
                icon="img"
                label={w.pick}
                onClick={() => show(!menu)}
                aria-expanded={menu}
              />
              {menu && (
                <div className="floating">
                  <Button onClick={() => camera.current?.click()}>{w.photo}</Button>
                  <Button onClick={() => gallery.current?.click()}>{w.chooseImage}</Button>
                  <Button onClick={() => show(false)}>{w.cancel}</Button>
                </div>
              )}
            </>
          )}
          {task && <small>{permissionLabels[permission][0]}</small>}
          {canSteer && (
            <button type="button" className="switchAction" onClick={() => order(!insert)}>
              {insert ? w.steer : w.queue}
              <Icon name="cd" size="s" />
            </button>
          )}
          {!online && <small>{w.draft}</small>}
          {upload !== undefined && (
            <small>
              {w.upload} {upload}%
            </small>
          )}
          <Button
            kind="primary"
            size="lg"
            disabled={blocked}
            aria-label={w.send}
            onPointerDown={() => {
              long.current = false;
              if (canSteer)
                timer.current = window.setTimeout(() => {
                  long.current = true;
                  send(true);
                }, 500);
            }}
            onPointerCancel={() => clearTimeout(timer.current)}
            onPointerUp={() => clearTimeout(timer.current)}
            onPointerLeave={() => clearTimeout(timer.current)}
            onClick={() => {
              if (!long.current) send();
              long.current = false;
            }}
          >
            {busy ? w.busy : w.send}
            <Icon name="up" />
          </Button>
        </div>
      </div>
    </section>
  );
}
