import {
  type IssueLink,
  type IssueRef,
  type IssueScope,
  type IssueStatus,
  issueId,
  type Task,
} from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Dialog } from "../../app/Dialog.tsx";
import { go } from "../../app/route.ts";
import { Button, Empty, Icon, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import {
  keyLabel,
  Loading,
  locationLabel,
  projectsFor,
  ScopeSelect,
  SettingsButton,
  scopes,
  useAction,
  useRead,
  useStatus,
} from "./shared.tsx";
import { issueText as t } from "./text.ts";

function Row({
  item,
  status,
  complete,
}: {
  item: IssueLink;
  status: IssueStatus;
  complete: boolean;
}) {
  const { issues } = useClient();
  const { ref } = item;
  const { busy, run } = useAction();
  const [confirm, ask] = useState(false);
  const { value, error } = useRead(issueId(ref), () => issues.detail({ ref }), "remote");
  const label = locationLabel(status, ref);
  const view = () => go({ page: "issues", ref });
  return (
    <div className="iss-link-row">
      <div className="f">
        <button type="button" className="fr" onClick={view} title={label}>
          <span className="gr">
            <Icon name="issue" size="s" />
          </span>
          <span className="el">{value?.title ?? (error ? t.unknownState : t.loading)}</span>
          <span className="sp" />
          <span className="k2 n">{keyLabel(ref)}</span>
        </button>
        <IconButton size="sm" icon="x" label={t.unlink} onClick={() => ask(true)} />
      </div>
      <div className="iss-link-meta k2 t12 el" title={label}>
        {label}
      </div>
      {complete && value && projectsFor(status, ref).length > 0 && (
        <div className="f iss-link-meta">
          <span>{t.followup}</span>
          {value.kind !== "unknown" && (
            <Button size="sm" onClick={() => go({ page: "issues", ref, focus: "comment" })}>
              {t.writeComment}
            </Button>
          )}
          {!!value.actions.length && (
            <Button size="sm" onClick={() => go({ page: "issues", ref, focus: "state" })}>
              {t.changeState}
            </Button>
          )}
        </div>
      )}
      {confirm && (
        <Dialog
          busy={busy}
          title={t.unlink}
          body={t.unlinkHint}
          confirm={t.unlink}
          onClose={() => ask(false)}
          onConfirm={() =>
            void run(async () => {
              await issues.unlink(item);
              ask(false);
            })
          }
        />
      )}
    </div>
  );
}
export function TaskIssues({ task }: { task: Task }) {
  const { issues } = useClient();
  const status = useStatus();
  const toast = useToast();
  const links = useRead(task.taskId, () => issues.links({ taskId: task.taskId }));
  const choices = status.value ? scopes(status.value) : [];
  const [chosen, select] = useState<IssueScope>();
  const [input, set] = useState("");
  const { busy, run } = useAction();
  if (!status.value) return <Loading {...status} />;
  if (!links.value) return <Loading {...links} />;
  function attach() {
    void run(async () => {
      const found: IssueRef[] = [];
      for (const scope of chosen ? [chosen] : choices) {
        try {
          found.push(await issues.resolve({ scope, value: input }));
        } catch {
          /* No network lookup until exactly one scope matches. */
        }
      }
      const ref = found[0];
      if (!ref || found.length !== 1) {
        toast(`${t.select} · ${t.scope}`);
        return;
      }
      await issues.link({ taskId: task.taskId, ref });
      set("");
      toast(t.opened);
    });
  }
  const current = status.value;
  return (
    <div className="pb iss-links">
      <div className="gh">{t.title}</div>
      <div className="gp">
        {links.value.length ? (
          links.value.map((item) => (
            <Row
              key={issueId(item.ref)}
              item={item}
              status={current}
              complete={task.state === "completed"}
            />
          ))
        ) : (
          <Empty>{t.noLinks}</Empty>
        )}
      </div>
      {choices.length ? (
        <>
          <ScopeSelect all status={current} choices={choices} value={chosen} onChange={select} />
          <div className="note">
            <input
              aria-label={t.linkInput}
              placeholder={t.linkInput}
              disabled={busy}
              value={input}
              onChange={(e) => set(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229 &&
                  input.trim()
                )
                  attach();
              }}
            />
            <Button size="sm" kind="primary" disabled={busy || !input.trim()} onClick={attach}>
              {busy ? t.working : t.link}
            </Button>
          </div>
        </>
      ) : (
        <SettingsButton />
      )}
    </div>
  );
}
