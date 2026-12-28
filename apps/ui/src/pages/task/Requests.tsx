import type { Answer, Approval, Question, Task, ToolDetails } from "@olivercode/contracts";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { useAction } from "../../composer/actions.ts";
import { type Action, baseName, isComposing, issue, once } from "../../composer/model.ts";
import { Button, Icon, Key, Spinner } from "../../kit/basic.tsx";
import { hasLayer } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { useAnswerFiles } from "./AnswerFiles.tsx";
import { scopeText } from "./Helpers/Grants.tsx";
import { h } from "./Helpers/text.ts";
import { PathLabel } from "./PathLabel.tsx";
import { relativeLabel } from "./path.ts";
import { answerDraft } from "./questionDrafts.ts";
import { type Field, fields, initialValues, primaryOption, validate, visible } from "./schema.ts";
import { t } from "./text.ts";
import type { ResponseEntry } from "./timeline.ts";
import "./requests.css";

function useRespond(taskId: string, requestId: string) {
  const { engine } = useClient();
  const [sent, setSent] = useState(false);
  const { run, pending } = useAction();
  const submit = (action: Extract<Action, { type: "approve" | "answer" }>) => {
    if (sent || pending) return;
    void run(() =>
      once(engine, JSON.stringify([taskId, requestId]), async () => {
        await issue(engine, action);
        setSent(true);
      }),
    );
  };
  return { submit, pending: sent || pending };
}
function withKeys(diffs: ToolDetails["diffs"]) {
  const occurrences = new Map<string, number>();
  return diffs.map((diff) => {
    const n = (occurrences.get(diff.path) ?? 0) + 1;
    occurrences.set(diff.path, n);
    return { diff, key: JSON.stringify([diff.path, n]) };
  });
}
export function Details({
  info,
  cwd,
  warnOutside,
  compact = false,
}: {
  info: ToolDetails;
  cwd: string;
  warnOutside?: boolean;
  compact?: boolean;
}) {
  return (
    <div className="oc-details">
      {info.command !== undefined && (
        <pre className="m" title={t.command}>
          {visible(info.command)}
        </pre>
      )}
      {info.paths.length > 0 && (
        <div className="fl" title={t.paths}>
          {Array.from(new Set(info.paths)).map((p) => (
            <div key={p}>
              <span className="k3">
                <Icon name="file" size="s" />
              </span>
              <PathLabel path={p} cwd={cwd} warnOutside={warnOutside} full />
            </div>
          ))}
        </div>
      )}
      {withKeys(info.diffs).map(({ diff, key }) => (
        <div className="oc-patch" key={key}>
          <PathLabel path={diff.path} cwd={cwd} warnOutside={warnOutside} className="m" full />
          {diff.oldText != null ? (
            <>
              <span className="rd">{t.before}</span>
              <pre className="m">{visible(diff.oldText)}</pre>
            </>
          ) : (
            <span>{t.added}</span>
          )}
          <span className="gr">{t.afterEdit}</span>
          <pre className="m">{visible(diff.newText)}</pre>
        </div>
      ))}
      {info.rawInput !== undefined && (
        <>
          {(!compact ||
            info.command !== undefined ||
            info.paths.length > 0 ||
            info.diffs.length > 0) && <div className="oc-label k2">{t.raw}</div>}
          <pre className="m" title={t.raw}>
            {visible(info.rawInput)}
          </pre>
        </>
      )}
      {info.rawInputTruncated && <div className="oc-label am">{t.truncated}</div>}
    </div>
  );
}
export function ApprovalCard({ task, approval }: { task: Task; approval: Approval }) {
  const keys = useKeys();
  const { submit, pending } = useRespond(task.taskId, approval.requestId);
  const best = primaryOption(approval);
  const kind = approval.toolKind;
  const label =
    approval.detailsMissing && kind === "execute"
      ? t.unclearCommand
      : visible(relativeLabel(task.workDir, approval.title)) +
        (approval.detailsMissing ? `，${t.unclear}` : "");
  const shortcut = !task.delegate && !approval.scope && !approval.detailsMissing && best;
  function choose(optionId: string) {
    submit({ type: "approve", taskId: task.taskId, requestId: approval.requestId, optionId });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!shortcut || hasLayer() || e.repeat || e.defaultPrevented || isComposing(e)) return;
      if (
        keys.match(e, "allow") &&
        !(
          e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,button,select,[contenteditable],.xterm")
        )
      ) {
        e.preventDefault();
        choose(shortcut.optionId);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  return (
    <section className="need oc-request" aria-label={t.details} aria-busy={pending}>
      <div className="oc-request-body">
        <div className="nh" title={visible(approval.title)}>
          <span className="am">
            <Icon name={approval.detailsMissing ? "info" : "shield"} />
          </span>
          <b>
            {agentName(task.agentId)} {label}
          </b>
          <span className="sp" />
          <bdi className="k3 m t12 oc-path" title={visible(task.workDir)}>
            {visible(baseName(task.workDir))}
          </bdi>
        </div>
        {approval.detailsMissing &&
          kind === "execute" &&
          approval.title &&
          approval.title !== t.runCommand && (
            <div className="oc-label">{visible(relativeLabel(task.workDir, approval.title))}</div>
          )}
        {approval.scope && (
          <div className="oc-helper-scope">
            <bdi>{scopeText(approval.scope)}</bdi>
            <div className="t12">
              <bdi>{visible(approval.scope.projectDir)}</bdi>
            </div>
            {approval.scope.tool === "delegate" && <div className="k2 t12">{h.grantHint}</div>}
          </div>
        )}
        {kind === "olivercode" && approval.command && (
          <div className="oc-helper-scope oc-app-action">{visible(approval.command)}</div>
        )}
        <Details
          info={kind === "olivercode" ? { ...approval, command: undefined } : approval}
          cwd={task.workDir}
          warnOutside
          compact={approval.detailsMissing}
        />
      </div>
      <div className="bs">
        {pending && <Spinner />}
        {!approval.options.length && <span>{t.noOptions}</span>}
        {approval.options.map((option) => {
          const reject = option.kind === "reject_once",
            primary = option === best;
          return (
            <Button
              key={option.optionId}
              disabled={pending}
              kind={primary ? (kind === "delete" && !reject ? "danger" : "primary") : undefined}
              onClick={() => choose(option.optionId)}
            >
              {reject && approval.detailsMissing && option.name !== t.deny && <span>{t.deny}</span>}
              <bdi>{visible(option.name || option.optionId)}</bdi>
              {option === shortcut && keys.map.allow && <Key>{keys.keys("allow").join(" ")}</Key>}
            </Button>
          );
        })}
      </div>
    </section>
  );
}

export function QuestionField({
  field: f,
  value,
  invalid,
  change,
}: {
  field: Field;
  value?: Answer[string];
  invalid: boolean;
  change: (v: Answer[string] | undefined) => void;
}) {
  let input: ReactNode;
  const label = f.label + (f.required ? " *" : "");
  if (f.type === "array") {
    const checked = Array.isArray(value) ? value : [];
    input = (
      <div className="oc-checks">
        {f.choices?.map((c) => (
          <label key={c.value}>
            <input
              type="checkbox"
              checked={checked.includes(c.value)}
              onChange={(e) =>
                change(
                  e.target.checked ? [...checked, c.value] : checked.filter((x) => x !== c.value),
                )
              }
            />
            {c.title}
            {c.description && <span className="k2">{c.description}</span>}
          </label>
        ))}
      </div>
    );
  } else if (f.choices || f.type === "boolean") {
    const choices = f.choices ?? [
      { value: "true", title: t.yes },
      { value: "false", title: t.no },
    ];
    const i = choices.findIndex((c) => value !== undefined && c.value === String(value));
    input = (
      <select
        className="fld"
        aria-label={label}
        value={i}
        onChange={(e) => {
          const selected = choices[Number(e.currentTarget.value)];
          change(
            !selected
              ? undefined
              : f.type === "boolean"
                ? selected.value === "true"
                : selected.value,
          );
        }}
      >
        <option value={-1}>{t.choose}</option>
        {choices.map((c, i) => (
          <option key={c.value} value={i}>
            {c.title}
            {c.description && ` · ${c.description}`}
          </option>
        ))}
      </select>
    );
  } else {
    const number = f.type !== "string";
    const type = number
      ? "number"
      : f.format === "uri"
        ? "url"
        : f.format === "date" || f.format === "email"
          ? f.format
          : "text";
    input = (
      <input
        className="fld"
        aria-label={label}
        type={type}
        step={f.type === "integer" ? 1 : number ? "any" : undefined}
        value={String(value ?? "")}
        onChange={(e) => change(e.target.value)}
      />
    );
  }
  return (
    <fieldset className="fg oc-field">
      <legend>{label}</legend>
      {f.description && <span className="k2">{f.description}</span>}
      {f.pattern && <code className="m">{visible(f.pattern)}</code>}
      {input}
      {invalid && (
        <span className="rd" role="alert">
          {t.invalid}
        </span>
      )}
    </fieldset>
  );
}
export function QuestionCard({
  task,
  entryId,
  question: q,
}: {
  task: Task;
  entryId: string;
  question: Question;
}) {
  const client = useClient();
  const { submit, pending: responding } = useRespond(task.taskId, q.requestId);
  const item = answerDraft(client, task.taskId, entryId);
  const { parts, reading, paste, controls } = useAnswerFiles(q.accepts, item.draft);
  const pending = responding || reading;
  const inputs = useMemo(() => fields(q.schema), [q.schema]);

  const [values, setValues] = useState(() => item.values ?? initialValues(inputs ?? []));
  const [invalid, setInvalid] = useState<string>();
  function change(name: string, value: Answer[string] | undefined) {
    const next = { ...values };
    if (value === undefined) delete next[name];
    else
      Object.defineProperty(next, name, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    setInvalid(undefined);
    setValues(next);
    item.values = next;
  }
  function answer(data: Answer | null) {
    if (!pending)
      submit({
        type: "answer",
        taskId: task.taskId,
        requestId: q.requestId,
        answer: data,
        attachments:
          data && parts.length ? parts.flatMap((p) => ("file" in p ? [p.file] : [])) : undefined,
      });
  }
  function send(data: Answer) {
    if (!inputs) return;
    const v = validate(inputs, data);
    if ("invalid" in v) setInvalid(v.invalid);
    else answer(v.answer);
  }
  const single =
    inputs?.length === 1 && inputs[0]?.type === "string" && inputs[0].choices
      ? inputs[0]
      : undefined;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        task.delegate ||
        !single ||
        e.repeat ||
        hasLayer() ||
        e.defaultPrevented ||
        isComposing(e) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,select,[contenteditable]")
      )
        return;
      const choice = single.choices?.[Number(e.key) - 1];
      if (choice) {
        e.preventDefault();
        send({ [single.name]: choice.value });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <form
      className="need oc-request"
      onPaste={inputs && !pending ? paste : undefined}
      aria-busy={pending}
      onKeyDown={(e) => {
        if (e.key === "Enter" && isComposing(e.nativeEvent)) e.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        send(values);
      }}
    >
      <div className="nh">
        <span className="am">
          <Icon name="msg" />
        </span>
        <b>{q.message}</b>
        <span className="sp" />
        {pending && <Spinner />}
        <Button size="sm" disabled={pending} onClick={() => answer(null)}>
          {t.refuse}
        </Button>
      </div>
      <fieldset className="oc-request-body oc-question-options" disabled={pending}>
        {inputs && controls}
        {typeof q.schema.description === "string" && (
          <div className="k2">{q.schema.description}</div>
        )}
        {!inputs ? (
          <div className="am">{t.unsupported}</div>
        ) : single ? (
          single.choices?.map((c, i) => (
            <button
              key={c.value}
              type="button"
              className="opt"
              onClick={() => send({ [single.name]: c.value })}
            >
              <Key>{i + 1}</Key>
              <b>{c.title}</b>
              <span className="k3">{c.description}</span>
            </button>
          ))
        ) : (
          inputs.map((f) => (
            <QuestionField
              key={f.name}
              field={f}
              value={Object.hasOwn(values, f.name) ? values[f.name] : undefined}
              change={(v) => change(f.name, v)}
              invalid={invalid === f.name}
            />
          ))
        )}
        {single && invalid !== undefined && <span className="rd">{t.invalid}</span>}
      </fieldset>
      {inputs && !single && (
        <div className="bs">
          <Button type="submit" kind="primary" disabled={pending}>
            {t.submit}
          </Button>
        </div>
      )}
    </form>
  );
}

export function ResponseDetails({ entry, cwd }: { entry: ResponseEntry; cwd: string }) {
  if (entry.kind === "question") {
    const q = entry.question;
    return (
      <>
        <div>{visible(q.message)}</div>
        <div>
          {q.status === "cancelled"
            ? t.canceled
            : q.answer
              ? Object.values(q.answer)
                  .map((v) => (v === true ? t.yes : v === false ? t.no : visible(String(v))))
                  .join("、")
              : t.declined}
        </div>
      </>
    );
  }
  const { approval: a, tool } = entry;
  const selected = a.options.find((o) => o.optionId === a.selected);
  // The final tool result may contain a command or patch missing from the request.
  const result = tool && {
    ...tool,
    rawInput: undefined,
    rawInputTruncated: false,
    command: tool.command !== a.command ? tool.command : undefined,
    paths: a.paths.length || a.diffs.length ? [] : tool.paths,
    diffs: a.diffs.length ? [] : tool.diffs,
  };
  return (
    <>
      <div>
        {visible(relativeLabel(cwd, a.title))} ·{" "}
        {a.status === "cancelled" ? (
          t.canceled
        ) : (
          <>
            {a.automatic ? t.automatic : t.approved} {visible(selected?.name || a.selected || "")}
          </>
        )}
      </div>
      {a.detailsMissing && <div className="am">{t.unclear}</div>}
      <Details info={a} cwd={cwd} warnOutside />
      {tool && (tool.status === "failed" || tool.status === "cancelled") && (
        <div className="rd">{tool.status === "failed" ? t.failed : t.canceled}</div>
      )}
      {result && (result.command || result.paths.length > 0 || result.diffs.length > 0) && (
        <Details info={result} cwd={cwd} warnOutside />
      )}
    </>
  );
}
