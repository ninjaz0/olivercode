import {
  type IssueCatalog,
  type IssueChange,
  type IssueDetail,
  type IssueOption,
  type IssueRef,
  type IssueScope,
  type IssueStatus,
  issueId,
} from "@olivercode/contracts";
import { scopeOf } from "@olivercode/issues/core";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";

import { Review } from "./Review.tsx";
import {
  Buttons,
  Field,
  Folder,
  Loading,
  Modal,
  projectsFor,
  ScopeSelect,
  SettingsButton,
  scopes,
  useRead,
} from "./shared.tsx";
import { issueText as t, warning } from "./text.ts";

const drafts = new Map<
  string,
  {
    title: string;
    body: string;
    labels: string[];
    assignees: string[];
    typeId: string;
    format?: boolean;
  }
>();
function Choices({
  options,
  current,
  selected,
  update,
  label,
}: {
  options: IssueOption[];
  current: IssueOption[];
  selected: string[];
  update: (ids: string[]) => void;
  label: string;
}) {
  const all = new Map([...options, ...current].map((item) => [item.id, item]));
  if (!all.size) return null;
  return (
    <fieldset className="iss-checks">
      <legend>{label}</legend>
      {[...all.values()].map((item) => (
        <label key={item.id}>
          <input
            type="checkbox"
            checked={selected.includes(item.id)}
            onChange={(e) =>
              update(
                e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
              )
            }
          />
          {item.name}
        </label>
      ))}
    </fieldset>
  );
}
type Props = {
  status: IssueStatus;
  detail?: IssueDetail;
  close: () => void;
  select?: (ref: IssueRef) => void;
  initial?: IssueScope;
};
function Form({
  scope,
  detail,
  status,
  close,
  select,
  catalog,
}: { scope: IssueScope; catalog: IssueCatalog } & Props) {
  const caps = status.connections.find(
    (c) => c.tracker === scope.tracker && c.account === scope.account && c.host === scope.host,
  )?.capabilities;
  const dirs = projectsFor(status, scope);
  const [projectDir, setDir] = useState(dirs[0] ?? "");
  const [change, setChange] = useState<IssueChange>();
  const key = JSON.stringify([issueId(detail?.ref ?? scope), detail?.version]);
  const assignees = detail?.assignees.map((a) => a.id) ?? [];
  const labels = detail?.labels.map((l) => l.id) ?? [];
  const [draft, set] = useState(
    () =>
      drafts.get(key) ?? {
        title: detail?.title ?? "",
        body: detail?.body ?? "",
        labels,
        assignees,
        typeId: "",
        format: false,
      },
  );
  function patch(next: Partial<typeof draft>) {
    const value = { ...draft, ...next };
    set(value);
    drafts.set(key, value);
  }
  const forms = [...catalog.templates, ...t.templates];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((s) => b.includes(s));
  const changes = {
    ...(draft.title !== detail?.title && { title: draft.title }),
    ...(draft.body !== (detail?.body ?? "") && { body: draft.body }),
    ...(!same(labels, draft.labels) && { labels: draft.labels }),
    ...(!same(assignees, draft.assignees) && { assignees: draft.assignees }),
  };
  function review() {
    setChange(
      detail
        ? { kind: "edit", ref: detail.ref, version: detail.version, ...changes }
        : {
            kind: "create",
            scope,
            ...changes,
            title: draft.title,
            typeId: draft.typeId || undefined,
          },
    );
  }
  return (
    <>
      {dirs.length > 1 && <Folder value={projectDir} dirs={dirs} set={setDir} />}
      {!detail && (
        <Field label={t.template}>
          <select
            defaultValue=""
            onChange={(e) => {
              const form = e.target.value ? forms[Number(e.target.value)] : undefined;
              if (form)
                patch({
                  title: form.title || draft.title,
                  body: form.body,
                  format: "warning" in form && !!form.warning,
                });
            }}
          >
            <option value="">{t.blank}</option>
            {forms.map((f, i) => (
              <option key={JSON.stringify([f.name, f.body])} value={i}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!detail && scope.tracker === "jira" && (
        <Field label={t.type}>
          <select value={draft.typeId} onChange={(e) => patch({ typeId: e.target.value })}>
            <option value="">{t.chooseType}</option>
            {catalog.types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={t.summary}>
        <input
          maxLength={255}
          value={draft.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </Field>
      <Field label={t.body}>
        <textarea
          rows={5}
          maxLength={100000}
          value={draft.body}
          onChange={(e) => patch({ body: e.target.value })}
        />
      </Field>
      {(draft.format || detail?.warnings.includes("format")) && <p>{warning.format}</p>}
      {caps?.labels && (
        <Choices
          options={catalog.labels}
          current={detail?.labels ?? []}
          selected={draft.labels}
          update={(labels) => patch({ labels })}
          label={t.labels}
        />
      )}
      {caps?.assignees &&
        (scope.tracker === "github" ? (
          <Choices
            options={catalog.assignees}
            current={detail?.assignees ?? []}
            selected={draft.assignees}
            update={(assignees) => patch({ assignees })}
            label={t.assignees}
          />
        ) : (
          <Field label={t.assignees}>
            <select
              value={draft.assignees[0] ?? ""}
              onChange={(e) => patch({ assignees: e.target.value ? [e.target.value] : [] })}
            >
              <option value="">{t.none}</option>
              {[
                ...new Map(
                  [...catalog.assignees, ...(detail?.assignees ?? [])].map((a) => [a.id, a]),
                ).values(),
              ].map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
        ))}
      <Buttons
        busy={false}
        close={close}
        ok={detail ? t.reviewEdit : t.reviewCreate}
        disabled={
          !draft.title.trim() ||
          !projectDir ||
          !Object.keys(changes).length ||
          (!detail && scope.tracker === "jira" && !draft.typeId)
        }
        submit={review}
      />
      {change && (
        <Review
          change={change}
          status={status}
          projectDir={projectDir}
          close={() => setChange(undefined)}
          verified={(r) => {
            drafts.delete(key);
            close();
            if (r.ref) select?.(r.ref);
          }}
        />
      )}
    </>
  );
}
export function Editor(props: Props) {
  const { issues } = useClient();
  const { initial, status, close } = props;
  const [detail] = useState(props.detail);
  const choices = scopes(status).filter(
    (s) =>
      projectsFor(status, s).length &&
      status.connections.some(
        (c) =>
          c.tracker === s.tracker &&
          c.account === s.account &&
          c.host === s.host &&
          c.capabilities.create,
      ),
  );
  const [scope, set] = useState<IssueScope | undefined>(
    detail
      ? scopeOf(detail.ref)
      : initial && choices.some((c) => issueId(c) === issueId(initial))
        ? scopeOf(initial)
        : choices.length === 1
          ? choices[0]
          : undefined,
  );
  const key = scope ? issueId(scope) : "";
  const result = useRead(key, () => (scope ? issues.catalog({ scope }) : Promise.reject()), false);
  return (
    <Modal busy={false} close={close} title={detail ? t.edit : t.add}>
      {!choices.length ? (
        <>
          <p>{t.bindHint}</p>
          <SettingsButton />
        </>
      ) : (
        <>
          {!detail && (
            <ScopeSelect status={status} choices={choices} value={scope} onChange={set} />
          )}
          {scope &&
            (result.value ? (
              <Form key={key} {...props} detail={detail} scope={scope} catalog={result.value} />
            ) : (
              <Loading {...result} />
            ))}
        </>
      )}
    </Modal>
  );
}
