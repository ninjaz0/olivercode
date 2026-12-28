import type {
  Answer,
  Computer,
  RemoteCall,
  RemoteEntry,
  RemoteReply,
  RemoteTask,
} from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Spinner } from "../kit/basic.tsx";
import { useToast } from "../kit/overlay.tsx";
import { QuestionField } from "../pages/task/Requests.tsx";
import { fields, initialValues, validate, visible } from "../pages/task/schema.ts";
import { Inspect } from "./Inspect.tsx";
import { useOperation } from "./state.tsx";
import { badge, errors, last, w } from "./text.ts";

export const drafts = new Map<string, string>();
export const address = (p: Computer, t: RemoteTask) =>
  JSON.stringify([p.hostId, p.grant?.deviceId, t.taskId]);
function Question({
  card,
  busy,
  send,
}: {
  card: Extract<RemoteEntry, { kind: "question" }>;
  busy: boolean;
  send: (answer: Answer | null) => void;
}) {
  const inputs = fields(card.schema);
  const [values, set] = useState(() => initialValues(inputs ?? [])),
    [invalid, mark] = useState<string>();
  return (
    <div className="pc-request">
      <b>{visible(card.message)}</b>
      {inputs?.map((field) => (
        <QuestionField
          key={field.name}
          field={field}
          value={Object.hasOwn(values, field.name) ? values[field.name] : undefined}
          invalid={invalid === field.name}
          change={(value) => {
            mark(undefined);
            const next = { ...values };
            if (value === undefined) {
              delete next[field.name];
              set(next);
            } else set({ ...next, [field.name]: value });
          }}
        />
      )) ?? <p>{w.only}</p>}
      <div className="pc-bar">
        <Button disabled={busy} onClick={() => send(null)}>
          {w.skip}
        </Button>
        {inputs && (
          <Button
            kind="primary"
            disabled={busy}
            onClick={() => {
              const out = validate(inputs, values);
              if ("answer" in out) send(out.answer);
              else mark(out.invalid);
            }}
          >
            {w.answer}
          </Button>
        )}
      </div>
    </div>
  );
}

type Page = Extract<RemoteReply, { type: "conversation" }>;
export function Conversation({ p, t }: { p: Computer; t: RemoteTask }) {
  const { computers } = useClient(),
    toast = useToast();
  const [page, set] = useState<Page>(),
    [more, prepend] = useState<RemoteEntry[]>([]),
    [older, prev] = useState<string | null>(),
    [version, update] = useState(0),
    [problem, show] = useState("");
  const { run, busy, error } = useOperation();
  const key = address(p, t),
    { taskId } = t,
    { hostId } = p;
  const [text, write] = useState(drafts.get(key) ?? "");
  const ref = useRef<HTMLDivElement>(null);
  const can = (scope: NonNullable<typeof p.grant>["permissions"][number]) =>
    p.grant?.permissions.includes(scope);
  const online = p.status === "online",
    details = can("details");
  const live = t.state === "running" || t.state === "queued";
  const uncertain = !!p.unconfirmed?.length;
  const disabled = busy || !online || uncertain;
  function draft(value: string) {
    write(value);
    if (value) drafts.set(key, value);
    else drafts.delete(key);
  }
  useEffect(() => {
    if (!online || !details) return;
    const refresh = version > 0 || t.updatedAt > 0;
    let timer: number | undefined,
      stopped = false;
    const read = async (cursor?: Page["cursor"]) => {
      let next = cursor;
      try {
        const result = await computers.visit({
          hostId,
          call: { type: "conversation", taskId, cursor },
        });
        if (stopped) return;
        if (result.type === "conversation" && result.task.taskId === taskId) {
          set(result);
          next = result.cursor;
          show("");
          const el = ref.current;
          if (el && ((!cursor && refresh) || el.scrollHeight - el.scrollTop - el.clientHeight < 80))
            requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
        } else if (result.type !== "unchanged")
          show(result.type === "error" ? (errors[result.code] ?? w.failed) : w.failed);
      } catch {
        if (!stopped) show(w.noRoute);
      }
      if (!stopped) timer = window.setTimeout(() => void read(next), live ? 1200 : 4000);
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [online, details, hostId, taskId, computers, live, version, t.updatedAt]);
  function action(call: RemoteCall) {
    run(async () => {
      const result = await computers.visit({ hostId, call });
      if (result.type === "error") return toast(errors[result.code] ?? w.rejected);
      if (result.type !== "receipt" || result.status === "unknown") return toast(w.uncertain);
      if (!["done", "accepted"].includes(result.status)) return toast(w.rejected);
      if (call.type === "send" && drafts.get(key) === call.text) draft("");
      toast(`${badge(p)} · ${w.reported}`);
      update((x) => x + 1);
    }, w.uncertain);
  }
  const entries = new Map([...more, ...(page?.entries ?? [])].map((e) => [e.entryId, e]));
  const before = older === undefined ? page?.nextBefore : older;
  const current = page?.task ?? t;
  return (
    <div className="pc-thread">
      <div className="pc-bar">
        <div className="pc-flex">
          <bdi className="el">{t.title}</bdi>
          <small>
            {badge(p)} · {last(p)}
          </small>
        </div>
        <Inspect p={p} taskId={taskId} />
        {can("compose") && (live || t.state.startsWith("awaiting_")) && (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() =>
              action({
                type: "stop",
                taskId,
                turnId: current.turnId,
                commandId: crypto.randomUUID(),
              })
            }
          >
            {w.stop}
          </Button>
        )}
      </div>
      {!online && <p role="status">{w.offline}</p>}
      {p.unconfirmed?.map((commandId) => (
        <button
          className="pk"
          key={commandId}
          type="button"
          disabled={!online || busy}
          onClick={() => action({ type: "receipt", commandId })}
        >
          {w.uncertain} · {w.receipt} {commandId.slice(0, 6)}
        </button>
      ))}
      <div className="pc-scroll" ref={ref}>
        {!details ? (
          <p>{t.progress?.label ?? w.read}</p>
        ) : !page && !problem && online ? (
          <Spinner />
        ) : null}
        {before && (
          <Button
            disabled={disabled}
            onClick={() =>
              run(async () => {
                const result = await computers.visit({
                  hostId,
                  call: { type: "conversation", taskId, before },
                });
                if (result.type !== "conversation") return toast(w.failed);
                prepend((old) => [...result.entries, ...old]);
                prev(result.nextBefore ?? null);
              })
            }
          >
            {w.earlier}
          </Button>
        )}
        {[...entries.values()].map((e) => {
          if (e.kind === "message")
            return (
              <div key={e.entryId} className={e.role === "assistant" ? "pc-reply" : "pc-ask"}>
                {e.text}
                {e.pictures?.map((img) => (
                  <img key={img.id} alt="" src={`data:${img.mimeType};base64,${img.data}`} />
                ))}
              </div>
            );
          if (e.kind === "plan")
            return (
              <div className="pc-reply" key={e.entryId}>
                {e.text}
              </div>
            );
          if (e.kind === "tool") return <small key={e.entryId}>{e.title}</small>;
          const common = { taskId, turnId: e.turnId, requestId: e.requestId };
          if (e.status !== "pending" || !can("respond"))
            return <small key={e.entryId}>{e.kind === "approval" ? e.title : e.message}</small>;
          if (e.kind === "question")
            return (
              <Question
                key={e.entryId}
                card={e}
                busy={disabled}
                send={(answer) =>
                  action({ ...common, type: "answer", answer, commandId: crypto.randomUUID() })
                }
              />
            );
          return (
            <div className="pc-request" key={e.entryId}>
              <b>{visible(e.title)}</b>
              <pre>
                {visible(
                  [
                    e.command,
                    ...e.paths,
                    ...e.diffs.map((d) => `${d.path}\n− ${d.oldText ?? ""}\n+ ${d.newText}`),
                    e.rawInput,
                  ]
                    .filter(Boolean)
                    .join("\n"),
                )}
              </pre>
              {e.detailsMissing && <p>{w.incomplete}</p>}
              <div className="pc-bar">
                {e.options
                  .filter((o) => !e.detailsMissing || o.kind === "reject_once")
                  .map((o) => (
                    <Button
                      key={o.optionId}
                      disabled={disabled}
                      kind={o.kind === "allow_once" ? "primary" : undefined}
                      onClick={() =>
                        action({
                          ...common,
                          type: "approve",
                          commandId: crypto.randomUUID(),
                          optionId: o.optionId,
                        })
                      }
                    >
                      {visible(o.name)} · {p.name}
                    </Button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      {(error || problem) && <p role="alert">{error || problem}</p>}
      {t.desktopOnly ? (
        <p>{w.only}</p>
      ) : (
        can("compose") && (
          <div className="pc-compose">
            <textarea
              aria-label={w.follow}
              placeholder={w.follow}
              value={text}
              onChange={(e) => draft(e.currentTarget.value)}
            />
            <div className="pc-bar">
              <span className="pc-flex">{current.agentId}</span>
              <Button
                kind="primary"
                disabled={disabled || !text.trim()}
                onClick={() =>
                  action({
                    type: "send",
                    taskId,
                    turnId: current.turnId,
                    commandId: crypto.randomUUID(),
                    text,
                    expectedPermission: current.permission,
                    when: live ? "next_turn" : undefined,
                  })
                }
              >
                {busy && <Spinner />}
                {w.send} {p.name}
              </Button>
            </div>
          </div>
        )
      )}
    </div>
  );
}
