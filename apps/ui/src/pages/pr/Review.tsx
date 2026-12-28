import {
  type ForgeAction,
  type ForgeDetail,
  type ForgeDraft,
  type ForgeThread,
  forgeLayers,
  forgeLines,
  gitPreferences,
} from "@olivercode/contracts";
import { Fragment, useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { useResource } from "../../diff/queries.ts";
import { Button, Icon, IconButton, LineCount } from "../../kit/basic.tsx";
import type { useDraft } from "./Draft.tsx";
import { type Context, Dialog, Pending, rev, short } from "./shared.tsx";
import { ThreadCard } from "./Threads.tsx";
import { actions, methods, t } from "./text.ts";

type Line = ForgeDraft["lines"][number];
type Plan = (action: ForgeAction) => void;
export function Code({
  ctx,
  commit,
  plan,
  note,
  focusThread,
  refresh,
}: {
  ctx: Context;
  commit?: string;
  plan: Plan;
  note: (line: Line) => void;
  focusThread?: string;
  refresh: (id: string) => void;
}) {
  const { forge } = useClient(),
    { scope, d } = ctx;
  const [closed, setClosed] = useState(new Set<string>()),
    [line, setLine] = useState<Line>();
  const load = useCallback(
    () => forge.commit({ ...scope, ...rev(d), oid: commit ?? "" }),
    [forge, scope, d, commit],
  );
  const q = useResource(commit ? load : null);
  if (commit && !q.data) return <Pending {...q} />;
  const files = q.data?.files ?? d.files;
  const threads = commit ? [] : d.threads;
  const missing = new Set(threads);
  const renderThread = (thread: ForgeThread, detached = false) => (
    <ThreadCard
      key={thread.id}
      thread={thread}
      ctx={ctx}
      refresh={refresh}
      focus={focusThread === thread.id}
      detached={detached}
    />
  );

  return (
    <>
      {q.data?.incomplete && <p className="am">{t.partial}</p>}
      {!files.length && !threads.length && <PendingOrEmpty />}
      {files.map((f) => {
        const rows = f.patch ? forgeLines(f.patch) : [];
        const byLine = new Map<number, ForgeThread[]>();
        for (const thread of threads) {
          if (
            thread.outdated ||
            !thread.line ||
            (thread.path !== f.path && !(thread.side === "LEFT" && thread.path === f.oldPath))
          )
            continue;
          const row = rows.find(
            (r) => (thread.side === "LEFT" ? r.before : r.after) === thread.line,
          );
          if (!row) continue;
          byLine.set(row.offset, [...(byLine.get(row.offset) ?? []), thread]);
          missing.delete(thread);
        }
        const open = !closed.has(f.path),
          seen = f.viewed === "viewed" || f.viewed === "local";
        return (
          <div className={open ? "fa open" : "fa"} key={f.path}>
            <div className="fh">
              <button
                type="button"
                className="f"
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(closed);
                  if (open) next.add(f.path);
                  else next.delete(f.path);
                  setClosed(next);
                }}
              >
                <span className="ar">
                  <Icon name="cr" size="xs" />
                </span>
                <Icon name="file" size="s" />
                <span className="m el">
                  {f.oldPath && `${f.oldPath} → `}
                  {f.path}
                </span>
                <span className="sp" />
                <LineCount added={f.additions} removed={f.deletions} />
              </button>
              {!commit && (
                <label className="seen">
                  <input
                    type="checkbox"
                    checked={seen}
                    onChange={() =>
                      plan({
                        kind: "view",
                        ...rev(d),
                        path: f.path,
                        fingerprint: f.fingerprint,
                        viewed: !seen,
                      })
                    }
                  />
                  {f.viewed === "local" ? t.local : t.seen}
                </label>
              )}
            </div>
            {open &&
              (f.patch ? (
                <div className="pr-lines">
                  {rows.map(({ text, before, after, offset }) => {
                    const kind = text.startsWith("+")
                      ? "add"
                      : text.startsWith("-")
                        ? "del"
                        : text.startsWith("@@")
                          ? "hunk"
                          : "";
                    const row = after ?? before;
                    return (
                      <Fragment key={offset}>
                        <div className={`pr-line m ${kind}`}>
                          {!commit &&
                          row &&
                          d.state === "open" &&
                          d.access.abilities.includes("review") ? (
                            <button
                              type="button"
                              title={t.selectLine}
                              aria-label={`${t.selectLine} ${row}`}
                              onClick={() =>
                                setLine({
                                  path: f.path,
                                  side: after ? "RIGHT" : "LEFT",
                                  line: row,
                                  body: "",
                                })
                              }
                            >
                              <span>{before}</span>
                              <span>{after}</span>
                            </button>
                          ) : (
                            <span>
                              <span>{before}</span>
                              <span>{after}</span>
                            </span>
                          )}
                          <code>{text}</code>
                        </div>
                        {byLine.get(offset)?.map((t) => renderThread(t))}
                      </Fragment>
                    );
                  })}
                </div>
              ) : (
                <div className="none">{t.noPatch}</div>
              ))}
          </div>
        );
      })}
      {[...missing].map((t) => renderThread(t, true))}
      {line && (
        <Dialog label={t.lineNote} close={() => setLine(undefined)}>
          <p>
            {line.path} · {line.line}
          </p>
          <textarea
            className="fld"
            rows={4}
            aria-label={t.opinion}
            value={line.body}
            onChange={(e) => setLine({ ...line, body: e.target.value })}
          />
          <Button
            kind="primary"
            disabled={!line.body.trim()}
            onClick={() => {
              note(line);
              setLine(undefined);
            }}
          >
            {t.add}
          </Button>
        </Dialog>
      )}
    </>
  );
}
export function PendingOrEmpty() {
  return <div className="none">{t.emptyPart}</div>;
}
type Editor = "review" | "comment" | "edit" | "request";
export function EditorWindow({
  mode,
  d,
  form,
  close,
  plan,
}: {
  mode: Editor;
  d: ForgeDetail;
  form: ReturnType<typeof useDraft>;
  close: () => void;
  plan: Plan;
}) {
  const [people, setPeople] = useState("");
  const { draft, update } = form;
  const { title, body, lines, verdict } = draft;
  const submit = () => {
    const v = rev(d);
    if (mode === "review") plan({ kind: "review", ...v, body, lines, verdict });
    if (mode === "request")
      plan({ kind: "request", ...v, reviewers: people.split(/[，,\s]+/).filter(Boolean) });
    if (mode === "comment") plan({ kind: "comment", ...v, body });
    if (mode === "edit") plan({ kind: "edit", ...v, title, body });
  };
  const blocked =
    mode === "request"
      ? !people.trim()
      : mode === "edit"
        ? !title.trim()
        : mode === "review"
          ? verdict !== "APPROVE" &&
            !body.trim() &&
            (!lines.length || verdict === "REQUEST_CHANGES")
          : !body.trim();
  return (
    <Dialog
      label={mode === "review" ? t.review : actions[mode]}
      close={close}
      error={mode === "request" ? undefined : form.error}
    >
      {mode === "request" ? (
        <input
          className="fld"
          value={people}
          placeholder={t.requestHint}
          aria-label={t.reviewers}
          onChange={(e) => setPeople(e.target.value)}
        />
      ) : (
        (form.pending ?? (
          <>
            {mode === "edit" && (
              <input
                className="fld"
                value={title}
                maxLength={256}
                aria-label={t.subject}
                onChange={(e) => update({ title: e.target.value })}
              />
            )}
            {mode === "review" && (
              <>
                <p>{t.reviewHint}</p>
                {lines.map((l, i) => (
                  <div key={JSON.stringify(l)} className="pr-row">
                    <div className="sp">
                      <b>
                        {l.path} · {l.line}
                      </b>
                      <div>{l.body}</div>
                    </div>
                    <IconButton
                      icon="x"
                      label={t.remove}
                      onClick={() => update({ lines: lines.filter((_, j) => j !== i) })}
                    />
                  </div>
                ))}
              </>
            )}
            <textarea
              aria-label={t.body}
              className="fld"
              rows={5}
              maxLength={60000}
              placeholder={t.opinion}
              value={body}
              onChange={(e) => update({ body: e.target.value })}
            />
            {mode === "review" && (
              <select
                className="fld"
                value={verdict}
                aria-label={t.review}
                onChange={(e) => update({ verdict: e.target.value as typeof verdict })}
              >
                <option value="COMMENT">{t.comment}</option>
                <option value="APPROVE">{t.approve}</option>
                <option value="REQUEST_CHANGES">{t.changes}</option>
              </select>
            )}
            <span className="k2 t12">{form.saved}</span>
          </>
        ))
      )}
      <div className="bs">
        <Button onClick={close}>{t.back}</Button>
        <Button
          kind="primary"
          disabled={blocked || (mode !== "request" && !!form.error)}
          onClick={submit}
        >
          {t.plan}
        </Button>
      </div>
    </Dialog>
  );
}
export function Merge({
  d,
  close,
  plan,
  taskId,
}: {
  d: ForgeDetail;
  close: () => void;
  plan: Plan;
  taskId?: string;
}) {
  const { settings } = useSettings();
  const dir = useApp((s) => (taskId ? s.tasks.get(taskId)?.projectDir : undefined));
  const prefs = gitPreferences(settings, dir);
  const preferred = prefs.mergeMethod ?? "squash";
  const [method, setMethod] = useState(
    d.access.methods.includes(preferred) ? preferred : (d.access.methods[0] ?? "squash"),
  );
  const [strip, setStrip] = useState(!!prefs.removeCredits);
  const removeCredits = strip && method !== "rebase";
  const has = (a: ForgeDetail["access"]["abilities"][number]) => d.access.abilities.includes(a);
  const clean =
    d.mergeable === "clean" &&
    ["passed", "none"].includes(d.checks) &&
    !["changes", "required"].includes(d.review) &&
    !d.draft &&
    !d.queued &&
    !d.auto;
  const revision = rev(d);
  return (
    <Dialog label={t.merge} close={close} width={410}>
      <div className="path m">
        {d.headBranch} · {short(d.head)} → {d.baseBranch} · {short(d.base)}
      </div>
      {d.access.methods.map((m) => (
        <label key={m} className="pr-row">
          <input type="radio" name="method" checked={m === method} onChange={() => setMethod(m)} />
          {methods[m]}
        </label>
      ))}
      {method !== "rebase" && (
        <label>
          <input type="checkbox" checked={strip} onChange={(e) => setStrip(e.target.checked)} />{" "}
          合并说明去掉助手署名
        </label>
      )}
      {!clean && <p>{d.mergeable === "conflict" ? t.conflict : t.blocked}</p>}
      <div className="pr-row">
        {has("auto") && !d.queued && (
          <Button
            onClick={() =>
              plan(
                d.auto
                  ? { kind: "cancelAuto", ...revision }
                  : { kind: "auto", ...revision, method, removeCredits },
              )
            }
            disabled={!d.auto && (d.draft || d.mergeable === "conflict")}
          >
            {d.auto ? t.cancelAuto : t.auto}
          </Button>
        )}
        {has("queue") && !d.auto && (
          <Button
            onClick={() => plan({ kind: d.queued ? "dequeue" : "queue", ...revision })}
            disabled={!d.queued && (d.draft || d.mergeable === "conflict")}
          >
            {d.queued ? t.dequeue : t.queue}
          </Button>
        )}
        <span className="sp" />
        <Button
          kind="primary"
          disabled={!clean || !has("merge")}
          onClick={() => plan({ kind: "merge", method, removeCredits, ...revision })}
        >
          {t.merge}
        </Button>
      </div>
      {d.stack.length > 1 && (
        <>
          <b>{t.stack}</b>
          {taskId && d.stack.at(-1)?.number === d.number && !d.incomplete.includes("stack") && (
            <Button
              size="sm"
              onClick={() =>
                plan({ kind: "replay", taskId, ...revision, layers: d.stack.map(rev) })
              }
            >
              {actions.replay}
            </Button>
          )}
          <div className="pr-row">
            {(["merge", "auto", "cancelAuto", "close"] as const).map((op) => (
              <Button
                key={op}
                size="sm"
                onClick={() =>
                  plan({
                    kind: "stack",
                    operation: op,
                    ...revision,
                    method,
                    layers: forgeLayers(d.stack, d.number, op).map(rev),
                  })
                }
              >
                {op === "merge" ? t.mergeDown : actions[op]}
              </Button>
            ))}
          </div>
        </>
      )}
    </Dialog>
  );
}
