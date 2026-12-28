import {
  type IssueChange,
  type IssuePlan,
  type IssueResult,
  type IssueStatus,
  issueId,
} from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Buttons, keyLabel, Loading, locationLabel, Modal, useAction, useRead } from "./shared.tsx";
import { actions, audiences, fields, resultText, issueText as t, warning } from "./text.ts";

export function Outcome({ result }: { result: IssueResult }) {
  return (
    <div role="status" className="iss-outcome">
      {resultText[result.status]} {result.missing.map((f) => fields[f] ?? f).join("、")}
      {result.ref && <span> · {keyLabel(result.ref)}</span>}
    </div>
  );
}

export function ApprovalContent({ plan, status }: { plan: IssuePlan; status: IssueStatus }) {
  const c = plan.change;
  const scope = c.kind === "create" ? c.scope : c.ref;
  return (
    <>
      <p className="iss-wrap">
        {locationLabel(status, scope)} {c.kind === "create" ? "" : keyLabel(c.ref)}
      </p>
      <p className="iss-wrap">{plan.projectDir}</p>
      {c.kind === "comment" && (
        <div className="iss-outcome">
          <b>{audiences[c.audience ?? "normal"]}</b>
          {"　"}
          {c.audience === "customer"
            ? t.customerTip
            : c.audience === "internal"
              ? t.internalTip
              : t.publicTip}
        </div>
      )}
      <div className="gp">
        {plan.fields.map((f) => (
          <div key={f.field} className="iss-review-row">
            <b>{fields[f.field]}</b>
            {f.before !== undefined && (
              <div className="k2 iss-content">
                {t.before}　{f.before || t.none}
              </div>
            )}
            <div className="iss-content">
              {f.before !== undefined && `${t.afterValue}　`}
              {f.after || t.clear}
            </div>
          </div>
        ))}
      </div>
      {plan.warnings.map((w) => (
        <p className="am" key={w}>
          {warning[w]}
        </p>
      ))}
      <p>{t.online}</p>
    </>
  );
}

export function Review({
  change,
  status,
  projectDir,
  close,
  verified,
}: {
  change: IssueChange;
  status: IssueStatus;
  projectDir: string;
  close: () => void;
  verified: (result: IssueResult) => void;
}) {
  const { issues } = useClient();
  const request = useRead(
    issueId(change.kind === "create" ? change.scope : change.ref),
    () => issues.plan({ projectDir, change }),
    false,
  );
  const { busy, run } = useAction();
  const toast = useToast();
  const [outcome, set] = useState<IssueResult>();
  const plan = request.value;
  const c = plan?.change;
  const confirm =
    c?.kind === "comment"
      ? c.audience === "customer"
        ? t.confirmCustomer
        : c.audience === "internal"
          ? t.confirmInternal
          : t.confirmComment
      : c?.kind === "create"
        ? t.confirmNew
        : t.confirm;
  function send() {
    if (!plan) return;
    void run(async () => {
      const { planId, version } = plan;
      const result = outcome
        ? await issues.recheck({ planId })
        : await issues.execute({ planId, version });
      if (result.status === "verified") {
        toast(resultText.verified);
        verified(result);
      } else set(result);
    });
  }
  return (
    <Modal
      title={change.kind === "comment" ? t.review : `${t.reviewEdit} · ${actions[change.kind]}`}
      close={close}
      busy={busy}
    >
      {!plan ? <Loading {...request} /> : <ApprovalContent plan={plan} status={status} />}
      {outcome && <Outcome result={outcome} />}
      {plan && (!outcome || outcome.status === "unknown") ? (
        <Buttons
          busy={busy}
          close={close}
          cancel={t.back}
          ok={outcome ? t.recheck : confirm}
          submit={send}
        />
      ) : (
        <Button onClick={close}>{t.back}</Button>
      )}
    </Modal>
  );
}
