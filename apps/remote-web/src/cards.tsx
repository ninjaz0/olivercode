import { useEffect, useId, useRef, useState } from "react";
import type { RemoteEntry, RemoteTask } from "../../../packages/contracts/src/remote.ts";
import { Button, Icon, Spinner } from "../../ui/src/kit/basic.tsx";
import {
  type Field,
  fields,
  initialValues,
  validate,
  visible,
} from "../../ui/src/pages/task/schema.ts";
import { paint } from "../../ui/src/render/paint.ts";
import { phone, usePhone } from "./phone.ts";
import { capabilities, remoteUUID } from "./platform.ts";
import { blank, sensitive } from "./session.ts";
import { words as w } from "./text.ts";

type Entry<K extends RemoteEntry["kind"]> = Extract<RemoteEntry, { kind: K }>;
function Chart({ visual }: { visual: NonNullable<Entry<"message">["visual"]> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => paint(canvas, visual);
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas.parentElement ?? canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      observer.disconnect();
      theme.disconnect();
    };
  }, [visual]);
  return (
    <figure className="chart">
      <canvas ref={ref} aria-label={visual.alt} />
      <figcaption>{visual.alt}</figcaption>
    </figure>
  );
}
function Input({
  field,
  value,
  change,
}: {
  field: Field;
  value?: Field["initial"];
  change: (v: NonNullable<Field["initial"]>) => void;
}) {
  const control = useId();
  const label = field.label + (field.required ? " *" : "");
  if (field.type === "array") {
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset>
        <legend>{label}</legend>
        {field.choices?.map((c) => (
          <label key={c.value}>
            <input
              type="checkbox"
              checked={selected.includes(c.value)}
              onChange={(e) =>
                change(
                  e.currentTarget.checked
                    ? [...selected, c.value]
                    : selected.filter((i) => i !== c.value),
                )
              }
            />
            {c.title}
            {c.description && <small>{c.description}</small>}
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <label htmlFor={control}>
      {label}
      {field.description && <small>{field.description}</small>}
      {field.choices || field.type === "boolean" ? (
        <select
          id={control}
          required={field.required}
          value={String(value ?? "")}
          onChange={(e) =>
            change(field.type === "boolean" ? e.target.value === "true" : e.target.value)
          }
        >
          <option value="" disabled>
            {w.choose}
          </option>
          {(
            field.choices ?? [
              { title: "是", value: "true" },
              { title: "否", value: "false" },
            ]
          ).map((c) => (
            <option key={c.value} value={c.value}>
              {c.title}
              {c.description && ` · ${c.description}`}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={control}
          type={field.type === "string" ? "text" : "number"}
          step={field.type === "integer" ? 1 : "any"}
          required={field.required}
          value={String(value ?? "")}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </label>
  );
}
function Question({ entry, task }: { entry: Entry<"question">; task: RemoteTask }) {
  const { drafts, busy, online, pending } = usePhone();
  const inputs = fields(entry.schema);
  const key = `answer:${entry.requestId}`;
  const saved = drafts.get(key);
  const values: ReturnType<typeof initialValues> = saved?.text
    ? JSON.parse(saved.text)
    : initialValues(inputs ?? []);
  const disabled = busy || !online || !!pending;
  function submit(skip: boolean) {
    const result = skip ? { answer: null } : inputs && validate(inputs, values);
    if (!result || "invalid" in result) {
      phone.toast(w.invalid);
      return;
    }
    if (!skip && sensitive(JSON.stringify(result.answer)) && !confirm(w.warn)) return;
    void phone.write(
      {
        type: "answer",
        taskId: task.taskId,
        turnId: entry.turnId,
        requestId: entry.requestId,
        commandId: remoteUUID(),
        answer: result.answer,
      },
      key,
    );
  }
  return (
    <section className="need">
      <div className="nh">
        <Icon name="msg" />
        <b>{visible(entry.message)}</b>
      </div>
      {inputs ? (
        <div className="fieldList">
          {inputs.map((f) => (
            <Input
              field={f}
              key={f.name}
              value={Object.hasOwn(values, f.name) ? values[f.name] : undefined}
              change={(v) =>
                phone.draft(key, { ...blank(), text: JSON.stringify({ ...values, [f.name]: v }) })
              }
            />
          ))}
        </div>
      ) : (
        <p>{w.deskForm}</p>
      )}
      {phone.can("respond") && phone.has("answer") ? (
        <div className="bs">
          <Button size="lg" onClick={() => submit(true)} disabled={disabled}>
            {w.skip}
          </Button>
          {inputs && (
            <Button size="lg" kind="primary" onClick={() => submit(false)} disabled={disabled}>
              {w.reply}
            </Button>
          )}
        </div>
      ) : (
        <p>{w.noRights}</p>
      )}
    </section>
  );
}
function Approval({ entry: e, task }: { entry: Entry<"approval">; task: RemoteTask }) {
  const { busy, online, pending } = usePhone();
  const missing =
    e.detailsMissing ||
    !(e.command?.trim() || e.rawInput?.trim() || e.diffs.length || e.paths.length);
  const options = e.options
    .filter((o) => o.kind === "reject_once" || (!missing && o.kind === "allow_once"))
    .sort((a, b) => Number(a.kind === "allow_once") - Number(b.kind === "allow_once"));
  const destructive = e.toolKind === "delete" || e.title.includes("删除");
  return (
    <section className="need">
      <div className="nh">
        <span className="am">
          <Icon name="shield" />
        </span>
        <b>{visible(e.title)}</b>
      </div>
      {e.command && <pre className="m">{visible(e.command)}</pre>}
      {e.paths.length > 0 && (
        <div className="fl">
          {[...new Set(e.paths)].map((p) => (
            <div key={p}>
              <Icon name="file" size="s" />
              <bdi>{visible(p)}</bdi>
            </div>
          ))}
        </div>
      )}
      {e.diffs.map((diff) => (
        <div key={JSON.stringify(diff)} className="compare">
          <bdi>{visible(diff.path)}</bdi>
          {diff.oldText != null && (
            <>
              <small>{w.before}</small>
              <pre>{visible(diff.oldText)}</pre>
            </>
          )}
          <small>{w.after}</small>
          <pre>{visible(diff.newText)}</pre>
        </div>
      ))}
      {e.rawInput && e.rawInput !== e.command && <pre>{visible(e.rawInput)}</pre>}
      {missing && <p className="am">{w.less}</p>}
      {phone.can("respond") && phone.has("approve") && options.length > 0 ? (
        <div className="bs">
          {options.map((o) => {
            const yes = o.kind === "allow_once";
            const caption =
              options.filter((x) => x.kind === o.kind).length > 1
                ? visible(o.name)
                : yes
                  ? destructive
                    ? w.delete
                    : w.once
                  : w.deny;
            return (
              <Button
                size="lg"
                key={o.optionId}
                kind={yes ? (destructive ? "danger" : "primary") : undefined}
                disabled={!online || busy || !!pending}
                onClick={() =>
                  void phone.write({
                    type: "approve",
                    taskId: task.taskId,
                    turnId: e.turnId,
                    requestId: e.requestId,
                    optionId: o.optionId,
                    commandId: remoteUUID(),
                  })
                }
              >
                {busy && <Spinner />}
                {caption}
              </Button>
            );
          })}
        </div>
      ) : (
        <p>{w.onlyDesktop}</p>
      )}
    </section>
  );
}
export function CameraImage({ src }: { src: string }) {
  const [open, show] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  function expand() {
    show(true);
    dialog.current?.showModal();
  }
  async function share() {
    const parts = /^data:image\/(png|jpeg|gif|webp);base64,(.+)$/.exec(src);
    if (!parts?.[2]) return;
    try {
      const bytes = Uint8Array.from(atob(parts[2]), (c) => c.charCodeAt(0));
      const file = new File([bytes], `OliverCode.${parts[1]}`, { type: `image/${parts[1]}` });
      if (!navigator.canShare({ files: [file] })) throw new Error();
      await navigator.share({ files: [file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) phone.toast(w.shareFailed);
    }
  }
  return (
    <>
      <button
        type="button"
        className="photo"
        onClick={expand}
        onContextMenu={(e) => {
          e.preventDefault();
          expand();
        }}
      >
        <img src={src} loading="lazy" alt={w.picture} />
      </button>
      <dialog ref={dialog} onClose={() => show(false)}>
        {open && (
          <>
            <img src={src} alt={w.picture} />
            <div className="toolbar">
              <a download="OliverCode" href={src}>
                {w.download}
              </a>
              {capabilities.share && <Button onClick={() => void share()}>{w.shareImage}</Button>}
              <Button onClick={() => dialog.current?.close()}>{w.back}</Button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
export function Card({ entry: e, task }: { entry: RemoteEntry; task: RemoteTask }) {
  if (e.kind === "message")
    return (
      <div className={e.role === "assistant" ? "said" : "me"}>
        <div>
          {e.text}
          {e.pictures?.map((p) => (
            <CameraImage src={`data:${p.mimeType};base64,${p.data}`} key={p.id} />
          ))}
          {e.missingPictures && <small>{w.pictureUnavailable}</small>}
          {e.visual && <Chart visual={e.visual} />}
        </div>
      </div>
    );
  if (e.kind === "plan") return <div className="said">{e.text}</div>;
  if (e.kind === "tool")
    return (
      <div className="step">
        {["pending", "in_progress"].includes(e.status) ? (
          <Spinner />
        ) : (
          <Icon name={e.status === "completed" ? "check" : "x"} />
        )}
        {e.title}
      </div>
    );
  if (e.status !== "pending" || e.turnId !== task.turnId)
    return (
      <div className="step">
        <Icon name="shield" />
        {e.kind === "approval" ? e.title : e.message} ·{" "}
        {e.status === "answered" ? w.answered : w.cancelled}
      </div>
    );
  if (task.desktopOnly) return <p>{w.login}</p>;
  return e.kind === "approval" ? (
    <Approval entry={e} task={task} />
  ) : (
    <Question entry={e} task={task} />
  );
}
