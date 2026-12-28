import type { ForgeAction, ForgeThread } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../kit/basic.tsx";
import { Confirm } from "./Confirm.tsx";
import { useDraft } from "./Draft.tsx";
import { type Context, date, rev } from "./shared.tsx";
import { problem, t, who } from "./text.ts";

type Props = { thread: ForgeThread; ctx: Context; refresh: (id: string) => void };
function action(
  { ctx, thread }: Props,
  edit: { body: string } | { resolved: boolean },
): ForgeAction {
  return {
    kind: "threads",
    ...rev(ctx.d),
    edits: [{ threadId: thread.id, version: thread.version, ...edit }],
  };
}

function Reply(props: Props & { close: () => void }) {
  const { thread, ctx, close, refresh } = props;
  const form = useDraft({ ...ctx.scope, ...rev(ctx.d), kind: "reply", threadId: thread.id });
  const [body, preview] = useState<string>();
  const field = useRef<HTMLTextAreaElement>(null);
  const ready = !form.pending;
  useEffect(() => {
    if (ready) field.current?.focus();
  }, [ready]);
  return (
    form.pending ?? (
      <>
        <div className="pr-note">
          <textarea
            ref={field}
            aria-label={t.reply}
            placeholder={t.say}
            maxLength={60000}
            rows={2}
            value={form.draft.body}
            onChange={(e) => form.update({ body: e.target.value })}
          />
          <Button size="sm" onClick={close}>
            {t.cancel}
          </Button>
          <Button
            size="sm"
            kind="primary"
            disabled={!form.draft.body.trim() || !!form.error}
            onClick={() => preview(form.draft.body)}
          >
            {t.plan}
          </Button>
        </div>
        {form.error != null ? (
          <span className="rd" role="alert">
            {problem(form.error)}
          </span>
        ) : (
          <span className="k2 t12">{form.saved}</span>
        )}
        {body && (
          <Confirm
            scope={ctx.scope}
            action={action(props, { body })}
            close={() => preview(undefined)}
            done={(r) => {
              if (r.outcome === "done" && body === form.draft.body) form.save(null);
              refresh(thread.id);
            }}
          />
        )}
      </>
    )
  );
}
export function ThreadCard(props: Props & { focus: boolean; detached?: boolean }) {
  const { thread: x, ctx, focus, detached, refresh } = props;
  const [reply, show] = useState(false),
    [change, plan] = useState<ForgeAction>();
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) {
      card.current?.focus({ preventScroll: true });
      card.current?.scrollIntoView({ block: "center" });
    }
  }, [focus]);
  return (
    <article tabIndex={-1} ref={card} className="gp pr-thread">
      <div className="pr-row t12">
        <span className="m k2 el" title={x.path}>
          {x.path}
        </span>
        {!!x.line && (
          <span className="k2">
            {x.side === "LEFT" ? t.left : t.right} {x.startLine && `${x.startLine}–`}
            {x.line} {t.line}
          </span>
        )}
        {x.outdated ? (
          <span className="tag">{t.outdated}</span>
        ) : (
          detached && <span className="tag">{t.noMatch}</span>
        )}
        <span className="sp" />
        {x.resolved && <span className="gr">{t.resolved}</span>}
      </div>
      {detached && x.context && <pre className="pr-prose m t12">{x.context}</pre>}
      {x.comments.map((c) => (
        <div key={c.id}>
          <b>{who(c.author)}</b> <span className="k2 t12">{date(c.at)}</span>
          <div className="pr-prose">{c.body}</div>
        </div>
      ))}
      {x.incomplete ? (
        <span className="am">{t.incompleteThread}</span>
      ) : reply ? (
        <Reply {...props} close={() => show(false)} />
      ) : (
        <div className="pr-row">
          {x.canReply && (
            <Button size="sm" onClick={() => show(true)}>
              {t.reply}
            </Button>
          )}
          {(x.resolved ? x.canReopen : x.canResolve) && (
            <Button
              size="sm"
              kind="outline"
              onClick={() => plan(action(props, { resolved: !x.resolved }))}
            >
              {x.resolved ? t.reopenThread : t.resolve}
            </Button>
          )}
        </div>
      )}
      {change && (
        <Confirm
          scope={ctx.scope}
          action={change}
          close={() => plan(undefined)}
          done={() => refresh(x.id)}
        />
      )}
    </article>
  );
}
