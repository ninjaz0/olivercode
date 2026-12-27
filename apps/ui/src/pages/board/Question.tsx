import type { Entry, Task } from "@olivercode/contracts";
import { useId, useState } from "react";
import { go } from "../../app/route.ts";
import { Button, Key, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { shared } from "../settings/text.ts";
import { answerOf, fieldsOf } from "./questions.ts";
import { t } from "./text.ts";
import { useReply } from "./useRequest.ts";

type QuestionEntry = Extract<Entry, { kind: "question" }>;
interface Props {
  task: Task;
  entry: QuestionEntry;
}
type Values = Map<string, string | string[]>;
const drafts = new WeakMap<QuestionEntry, Values>();

function Form({ entry, task, onClose }: { onClose: () => void } & Props) {
  const { send, busy } = useReply(task, entry);
  const [values, setValues] = useState<Values>(() => drafts.get(entry) ?? new Map());
  const prefix = useId();
  const [invalid, setInvalid] = useState(false);
  const fields = fieldsOf(entry.question.schema);
  if (!fields) return null;
  const update = (key: string, value: string | string[]) => {
    const next = new Map(values).set(key, value);
    drafts.set(entry, next);
    setValues(next);
    setInvalid(false);
  };
  const submit = (decline = false) => {
    const answer = decline ? null : answerOf(fields, values);
    if (answer === undefined) return setInvalid(true);
    void send({ type: "answer", answer }).then((ok) => {
      if (ok) {
        drafts.delete(entry);
        onClose();
      }
    });
  };
  return (
    <Sheet label={t.answer} width={470} onClose={onClose} className="board-form">
      <h3>{entry.question.message}</h3>
      {fields.map((f) => {
        const value = values.get(f.key) ?? "";
        const items = Array.isArray(value) ? value : [];
        const id = prefix + f.key;
        const label = (
          <span key={f.key}>
            {f.label}
            {f.required && <span className="am"> · {t.required}</span>}
          </span>
        );
        const hint = f.hint && <small className="k2">{f.hint}</small>;
        return f.type === "array" ? (
          <fieldset key={f.key} className="fg">
            <legend>{label}</legend>
            {hint}
            {f.choices?.map((v) => (
              <label key={v}>
                <input
                  type="checkbox"
                  checked={items.includes(v)}
                  onChange={(e) =>
                    update(
                      f.key,
                      e.target.checked ? [...items, v] : items.filter((item) => item !== v),
                    )
                  }
                />
                {v}
              </label>
            ))}
          </fieldset>
        ) : (
          <label key={f.key} className="fg" htmlFor={id}>
            {label}
            {hint}
            {f.choices || f.type === "boolean" ? (
              <select
                id={id}
                className="fld"
                value={value}
                onChange={(e) => update(f.key, e.target.value)}
              >
                <option value="">{t.choose}</option>
                {f.type === "boolean" ? (
                  <>
                    <option value="true">{t.yes}</option>
                    <option value="false">{t.no}</option>
                  </>
                ) : (
                  f.choices?.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))
                )}
              </select>
            ) : f.type === "string" ? (
              <textarea
                rows={2}
                id={id}
                className="fld"
                value={value}
                onChange={(e) => update(f.key, e.target.value)}
              />
            ) : (
              <input
                id={id}
                className="fld"
                type="number"
                min={f.min}
                max={f.max}
                step={f.type === "integer" ? 1 : "any"}
                value={value}
                onChange={(e) => update(f.key, e.target.value)}
              />
            )}
          </label>
        );
      })}
      {invalid && <p role="alert">{t.invalid}</p>}
      <div className="bs">
        <Button onClick={onClose}>{shared.cancel}</Button>
        <Button disabled={busy} onClick={() => submit(true)}>
          {t.decline}
        </Button>
        <Button kind="primary" disabled={busy} onClick={() => submit()}>
          {busy && <Spinner />}
          {t.answer}
        </Button>
      </div>
    </Sheet>
  );
}

export function QuestionActions({ entry, task, compact }: Props & { compact?: boolean }) {
  const [editing, setEditing] = useState<QuestionEntry>();
  const { busy, send } = useReply(task, entry);
  const { message, schema } = entry.question;
  const fields = fieldsOf(schema);
  const first = fields?.[0];
  const choices = fields?.length === 1 && first?.type === "string" ? first.choices : undefined;
  const quick =
    first &&
    choices &&
    (!compact || (choices.length <= 3 && choices.every((v) => v.length <= 4))) &&
    choices.every((v) => answerOf([first], new Map([[first.key, v]])));
  return (
    <>
      {compact ? (
        <>
          <b className="am el" title={message}>
            {message || t.waitAnswer}
          </b>
          <span className="sp" />
        </>
      ) : (
        <h4>{message}</h4>
      )}
      {busy && <Spinner />}
      {quick ? (
        choices.map((v, i) => (
          <button
            type="button"
            className={compact ? "btn sm o" : "opt"}
            key={v}
            disabled={busy}
            onClick={() => {
              void send({ type: "answer", answer: { [first.key]: v } });
            }}
          >
            {!compact && <Key>{i + 1}</Key>}
            <span className="b">{v}</span>
          </button>
        ))
      ) : (
        <Button
          size="sm"
          kind="primary"
          disabled={busy}
          onClick={() => (fields ? setEditing(entry) : go({ page: "task", taskId: task.taskId }))}
        >
          {fields ? t.answer : t.open}
        </Button>
      )}
      {editing === entry && (
        <Form task={task} entry={entry} onClose={() => setEditing(undefined)} />
      )}
    </>
  );
}
