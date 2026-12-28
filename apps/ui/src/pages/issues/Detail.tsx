import {
  type IssueChange,
  type IssueDetail,
  type IssueLink,
  type IssueRef,
  type IssueStatus,
  issueId,
} from "@olivercode/contracts";
import { same } from "@olivercode/issues/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { Dispatch } from "./Dispatch.tsx";
import { Editor } from "./Editor.tsx";
import { Review } from "./Review.tsx";
import {
  Buttons,
  Folder,
  keyLabel,
  Loading,
  locationLabel,
  Modal,
  projectsFor,
  SettingsButton,
  useAction,
  useRead,
} from "./shared.tsx";
import { audiences, reactions, issueText as t, warning } from "./text.ts";

const comments = new Map<string, { body: string; start: number; end: number }>();
type Audience = "normal" | "internal" | "customer";
function CommentBox({
  detail,
  audience,
  send,
  focus,
}: {
  detail: IssueDetail;
  audience: Audience;
  send: (change: IssueChange, clear: () => void) => void;
  focus?: boolean;
}) {
  const key = JSON.stringify([issueId(detail.ref), audience]);
  const [body, set] = useState(comments.get(key)?.body ?? "");
  const input = useRef<HTMLTextAreaElement>(null);
  const label = audience === "normal" ? t.comment : audiences[audience];
  useEffect(() => {
    const saved = comments.get(key);
    if (saved) input.current?.setSelectionRange(saved.start, saved.end);
    if (focus) input.current?.focus();
  }, [focus, key]);
  return (
    <div className="note">
      <textarea
        aria-label={label}
        rows={1}
        maxLength={100000}
        ref={input}
        value={body}
        placeholder={label}
        onSelect={(e) => {
          const el = e.currentTarget;
          comments.set(key, { body: el.value, start: el.selectionStart, end: el.selectionEnd });
        }}
        onChange={(e) => {
          const el = e.target;
          set(el.value);
          comments.set(key, { body: el.value, start: el.selectionStart, end: el.selectionEnd });
        }}
      />
      <Button
        size="sm"
        kind="primary"
        disabled={!body.trim()}
        onClick={() =>
          send(
            { kind: "comment", ref: detail.ref, version: detail.version, audience, body },
            () => {
              comments.delete(key);
              set("");
            },
          )
        }
      >
        {audience === "normal" ? t.send : label}
      </Button>
    </div>
  );
}
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sr">
      <span>{label}</span>
      <div className="v">{children}</div>
    </div>
  );
}
function Attach({
  links,
  issue,
  close,
}: {
  links: IssueLink[];
  issue: IssueRef;
  close: () => void;
}) {
  const { issues } = useClient();
  const tasks = useApp((s) => s.tasks);
  const { busy, run } = useAction();
  const [taskId, set] = useState("");
  return (
    <Modal title={t.attach} busy={busy} close={close}>
      {links.map((l) => (
        <div className="f" key={l.taskId}>
          <button
            type="button"
            className="el bl"
            onClick={() => go({ page: "task", taskId: l.taskId, panel: "issues" })}
          >
            {tasks.get(l.taskId)?.title ?? t.viewTask}
          </button>
          <span className="sp" />
          <Button
            size="sm"
            disabled={busy}
            title={t.unlinkHint}
            onClick={() =>
              void run(async () => {
                await issues.unlink(l);
              })
            }
          >
            {t.unlink}
          </Button>
        </div>
      ))}
      <select aria-label={t.attach} value={taskId} onChange={(e) => set(e.target.value)}>
        <option value="">{t.select}</option>
        {[...tasks.values()]
          .filter((task) => !task.sideOf && !links.some((l) => l.taskId === task.taskId))
          .map((task) => (
            <option value={task.taskId} key={task.taskId}>
              {task.title} · {task.projectDir}
            </option>
          ))}
      </select>
      <p>{t.unlinkHint}</p>
      <Buttons
        busy={busy}
        disabled={!taskId}
        close={close}
        ok={t.link}
        submit={() =>
          void run(async () => {
            await issues.link({ ref: issue, taskId });
            close();
          })
        }
      />
    </Modal>
  );
}
type Props = {
  revision: number;
  issue: IssueRef;
  status: IssueStatus;
  focus?: "state" | "comment";
};
export function Detail({ revision, issue, status, focus }: Props) {
  const { issues, shell } = useClient();
  const { run } = useAction();
  const key = JSON.stringify([issueId(issue), revision]);
  const data = useRead(key, () => issues.detail({ ref: issue }), "remote");
  const links = useRead(key, () => issues.links({ ref: issue }));
  const [panel, show] = useState<"edit" | "dispatch" | "attach" | "customer" | "react">();
  const [review, ask] = useState<{ change: IssueChange; clear?: () => void }>();
  const [limit, more] = useState(10);
  const [folder, choose] = useState("");
  const target = useRef<HTMLDivElement>(null);
  const dirs = projectsFor(status, issue);
  const dir = dirs.includes(folder) ? folder : (dirs[0] ?? "");
  const caps = status.connections.find((c) => same(c, issue))?.capabilities;
  const first = links.value?.[0];
  const detail = data.value;
  useEffect(() => {
    if (focus === "state" && detail)
      target.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  }, [focus, detail]);
  if (!detail)
    return (
      <div className="pd2">
        <Loading {...data} />
        <SettingsButton />
      </div>
    );
  const close = () => show(undefined);
  const state = detail.state;
  const send = (change: IssueChange, clear?: () => void) => ask({ change, clear });
  const targetVersion = { ref: issue, version: detail.version };
  const writable = !!dir && !!caps;
  return (
    <div className="pd2">
      <div className="ph">
        <b className="el" title={detail.title}>
          {detail.title}
        </b>
        <span className="n k2">{keyLabel(issue)}</span>
        <span className="sp" />
        {writable && caps.edit && (
          <IconButton size="sm" icon="pen" label={t.edit} onClick={() => show("edit")} />
        )}
        <IconButton size="sm" icon="link" label={t.attach} onClick={() => show("attach")} />
        {first && (
          <Button
            size="sm"
            kind="outline"
            onClick={() => go({ page: "task", taskId: first.taskId, panel: "issues" })}
          >
            {t.viewTask}
            {(links.value?.length ?? 0) > 1 && ` · ${links.value?.length}`}
          </Button>
        )}
        <Button
          size="sm"
          kind="primary"
          aria-label={t.ai}
          title={t.ai}
          onClick={() => show("dispatch")}
        >
          {t.dispatch}
        </Button>
      </div>
      <div className="pb">
        <div className="iss-body">
          {detail.warnings.map((w) => (
            <p className="am" key={w}>
              {warning[w]}
            </p>
          ))}
          {detail.original && (
            <details>
              <summary>{t.original}</summary>
              <pre className="iss-content">{detail.original}</pre>
            </details>
          )}
          <div className="say iss-content">{detail.body || t.none}</div>
          {!writable && (
            <div className="iss-outcome">
              {t.readonly} · {t.bindHint} <SettingsButton />
            </div>
          )}
          {dirs.length > 1 && <Folder value={dir} set={choose} dirs={dirs} />}
          <div className="gp">
            <Line label={t.progress}>
              <div ref={target} className="iss-options">
                {writable && caps.transition && detail.actions.length ? (
                  <fieldset className="seg sm" aria-label={t.progress}>
                    {(issue.tracker === "jira" ||
                      !detail.actions.some((a) => a.id === state.id)) && (
                      <button type="button" aria-pressed="true" disabled>
                        {state.name}
                      </button>
                    )}
                    {detail.actions.map((a) => (
                      <button
                        type="button"
                        key={a.id}
                        aria-pressed={issue.tracker !== "jira" && a.id === state.id}
                        onClick={() => {
                          if (issue.tracker === "jira" || a.id !== state.id)
                            send({ kind: "transition", ...targetVersion, actionId: a.id });
                        }}
                      >
                        {a.name}
                      </button>
                    ))}
                  </fieldset>
                ) : (
                  state.name
                )}
              </div>
            </Line>
            {detail.priority && (
              <Line label={t.priority}>
                {writable && caps.priority ? (
                  <fieldset className="seg sm" aria-label={t.priority}>
                    {detail.priorities.map((p) => (
                      <button
                        type="button"
                        key={p.id}
                        aria-pressed={detail.priority?.id === p.id}
                        onClick={() => {
                          if (p.id !== detail.priority?.id)
                            send({ kind: "edit", ...targetVersion, priority: p.id });
                        }}
                      >
                        {p.name}
                      </button>
                    ))}
                  </fieldset>
                ) : (
                  detail.priority.name
                )}
              </Line>
            )}
            <Line label={t.source}>
              <bdi>
                {locationLabel(status, issue)}，{detail.author}
              </bdi>
            </Line>
            {detail.typeName && <Line label={t.type}>{detail.typeName}</Line>}
            <Line label={t.labels}>
              {detail.labels.map((l) => (
                <span className="tag X" key={l.id}>
                  {l.name}
                </span>
              ))}
              {!detail.labels.length && t.none}
            </Line>
            <Line label={t.assignees}>
              {detail.assignees.map((a) => a.name).join("、") || t.none}
            </Line>
            {issue.tracker !== "jira" && (
              <Line label={t.pulls}>
                {detail.pulls.length
                  ? detail.pulls.map((p) => (
                      <button
                        type="button"
                        className="bl"
                        key={p.url}
                        title={p.url}
                        onClick={() =>
                          void run(async () => {
                            await shell.openUrl({ url: p.url });
                          })
                        }
                      >
                        <bdi>{p.title}</bdi> <Icon name="ext" size="xs" />
                      </button>
                    ))
                  : t.none}
              </Line>
            )}
          </div>
          <div className="f iss-discussion">
            <b>{t.discussion}</b>
            <span className="sp" />
            {writable && !!caps.reactions.length && (
              <Button size="sm" onClick={() => show("react")}>
                {detail.reacted.map((r) => reactions[r] ?? r).join(" ")} {t.feedback}
              </Button>
            )}
          </div>
          {detail.comments.length > limit && (
            <Button size="sm" onClick={() => more((n) => n + 25)}>
              {t.older}
            </Button>
          )}
          {detail.comments.slice(-limit).map((c) => (
            <div key={c.id} className="iss-comment">
              <b>{c.author}</b>{" "}
              {c.audience && c.audience !== "normal" && (
                <span className="tag X">{audiences[c.audience]}</span>
              )}
              {c.warning && <span className="am">{warning[c.warning]}</span>}
              <div className="iss-content">{c.body}</div>
            </div>
          ))}
          {writable && caps.comment && detail.kind !== "unknown" && (
            <>
              <CommentBox
                key={detail.kind}
                detail={detail}
                focus={focus === "comment"}
                audience={detail.kind === "service" ? "internal" : "normal"}
                send={send}
              />
              {detail.kind === "service" && (
                <div className="f iss-customer">
                  <span className="k2 t12">{t.internalTip}</span>
                  <span className="sp" />
                  <Button size="sm" kind="outline" onClick={() => show("customer")}>
                    {t.customer}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {panel === "attach" && <Attach links={links.value ?? []} issue={issue} close={close} />}
      {panel === "dispatch" && <Dispatch detail={detail} status={status} close={close} />}
      {panel === "edit" && <Editor detail={detail} status={status} close={close} />}
      {panel === "customer" && (
        <Modal title={t.customer} busy={false} close={close}>
          <p>{t.customerTip}</p>
          <CommentBox detail={detail} audience="customer" send={send} />
        </Modal>
      )}
      {panel === "react" && (
        <Modal title={t.feedback} busy={false} close={close}>
          <div className="f">
            {caps?.reactions.map((r) => (
              <Button
                key={r}
                disabled={detail.reacted.includes(r)}
                onClick={() => send({ kind: "react", ...targetVersion, reaction: r })}
              >
                {reactions[r] ?? r}
              </Button>
            ))}
          </div>
        </Modal>
      )}
      {review && (
        <Review
          change={review.change}
          status={status}
          projectDir={dir}
          close={() => ask(undefined)}
          verified={() => {
            review.clear?.();
            ask(undefined);
            close();
          }}
        />
      )}
    </div>
  );
}
