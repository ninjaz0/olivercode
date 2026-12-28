import {
  effectiveSettings,
  type IssueDetail,
  type IssuePreview,
  type IssueStatus,
} from "@olivercode/contracts";
import { useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { usable } from "../../composer/Choices.tsx";
import { Segmented } from "../../kit/basic.tsx";
import {
  Buttons,
  Field,
  Folder,
  keyLabel,
  locationLabel,
  Modal,
  projectsFor,
  useAction,
} from "./shared.tsx";
import { audiences, issueText as t } from "./text.ts";

export function Dispatch({
  detail,
  status,
  close,
}: {
  detail: IssueDetail;
  status: IssueStatus;
  close: () => void;
}) {
  const { issues } = useClient();
  const { busy, run } = useAction();
  const agents = [...useApp((s) => s.agents).values()].map((a) => a.status).filter(usable);
  const { settings } = useSettings();
  const [projectDir, folder] = useState(projectsFor(status, detail.ref)[0] ?? "");
  const defaults = effectiveSettings(settings, projectDir);
  const [chosen, agent] = useState<string>();
  const [separate, setCopy] = useState<boolean>();
  const copy = separate ?? defaults.place === "copy";
  const preferred = agents.find((a) => a.agentId === defaults.agentId);
  const agentId =
    chosen ??
    (preferred?.capabilities.plan
      ? preferred.agentId
      : (agents.find((a) => a.capabilities.plan)?.agentId ??
        preferred?.agentId ??
        agents[0]?.agentId ??
        ""));
  const model =
    preferred?.agentId === agentId
      ? preferred.models.find((m) => m.id === defaults.modelId)
      : undefined;
  const [mode, setMode] = useState<"plan" | "do">("plan");
  const [includeBody, include] = useState(true);
  const [commentIds, select] = useState<string[]>([]);
  const [preview, setPreview] = useState<IssuePreview>();
  const canPlan = agents.find((a) => a.agentId === agentId)?.capabilities.plan;
  const submit = () =>
    void run(async () => {
      if (preview) {
        const { taskId } = await issues.start({ planId: preview.planId, version: preview.version });
        close();
        go({ page: "task", taskId, panel: "issues" });
      } else
        setPreview(
          await issues.preview({
            ref: detail.ref,
            version: detail.version,
            agentId,
            modelId: model?.id,
            projectDir,
            mode,
            copy,
            includeBody,
            commentIds,
          }),
        );
    });
  return (
    <Modal busy={busy} close={close} title={t.ai}>
      <p>
        {locationLabel(status, detail.ref)} · {keyLabel(detail.ref)}
      </p>
      {preview ? (
        <>
          <b>
            {agentName(preview.dispatch.agentId)}
            {preview.dispatch.modelId ? ` · ${preview.dispatch.modelId}` : ""} ·{" "}
            {preview.dispatch.mode === "plan" ? t.plan : t.do} ·{" "}
            {preview.dispatch.copy ? t.copy : t.folder}
          </b>
          <div className="iss-wrap">{preview.dispatch.projectDir}</div>
          <b>{t.toAI}</b>
          <pre className="iss-content iss-preview">{preview.prompt}</pre>
        </>
      ) : (
        <fieldset className="iss-form" disabled={busy}>
          <Folder
            value={projectDir}
            set={(dir) => {
              folder(dir);
              agent(undefined);
              setCopy(undefined);
            }}
          />
          <Field label={t.agent}>
            <select value={agentId} onChange={(e) => agent(e.target.value)}>
              {agents.map((a) => (
                <option key={a.agentId} value={a.agentId}>
                  {agentName(a.agentId)}
                </option>
              ))}
            </select>
          </Field>
          {!agents.length && <p>{t.noAgent}</p>}
          <Segmented<"plan" | "do">
            label={t.mode}
            value={mode}
            wide
            options={[
              { value: "plan", label: t.plan },
              { value: "do", label: t.do },
            ]}
            onChange={setMode}
          />
          {mode === "plan" && !canPlan && <p>{t.noAgent}</p>}
          <label>
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
            {t.copy}
          </label>
          <label>
            <input
              type="checkbox"
              checked={includeBody}
              onChange={(e) => include(e.target.checked)}
            />
            {t.include}
          </label>
          {!!detail.comments.length && (
            <fieldset className="iss-checks iss-comments">
              <legend>{t.includeComments}</legend>
              {detail.comments.map((c) => (
                <label key={c.id}>
                  <input
                    type="checkbox"
                    checked={commentIds.includes(c.id)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...commentIds, c.id]
                          : commentIds.filter((id) => id !== c.id),
                      )
                    }
                  />
                  <span className="el">
                    {c.author} · {c.audience && audiences[c.audience]}　{c.body}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </fieldset>
      )}
      <p>{t.noOnline}</p>
      <Buttons
        busy={busy}
        close={preview ? () => setPreview(undefined) : close}
        cancel={preview ? t.back : t.cancel}
        disabled={!projectDir || !agentId || (mode === "plan" && !canPlan)}
        ok={preview ? t.confirmStart : t.preview}
        submit={submit}
      />
    </Modal>
  );
}
