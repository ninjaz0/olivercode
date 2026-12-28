import {
  type AppClient,
  credential,
  type ForgeDraft,
  gitPreferences,
  type Task,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { problem as writingProblem } from "../../writing/text.ts";
import { Dialog, Pending, useAction } from "./shared.tsx";
import { problem, t } from "./text.ts";
import { generate, type Item } from "./writing.ts";

type Key = Parameters<AppClient["forge"]["draft"]>[0];
export const blank: ForgeDraft = { body: "", title: "", lines: [], verdict: "COMMENT" };
export function useDraft(key: Key, initial = blank) {
  const { forge } = useClient();
  const k = JSON.stringify(key);
  const q = useResource(useCallback(() => forge.draft(JSON.parse(k)), [forge, k]));
  const [local, setLocal] = useState<ForgeDraft>(),
    [saved, setSaved] = useState(""),
    [error, setError] = useState<unknown>();
  const revision = useRef(0);
  const draft = local ?? q.data?.draft ?? initial;
  const toast = useToast();
  const save = (d: ForgeDraft | null) => {
    const token = ++revision.current;
    setLocal(d ?? blank);
    setSaved("");
    setError(undefined);
    if (d && credential.test(JSON.stringify(d))) {
      setError({ code: "sensitive" });
      return;
    }
    void forge.saveDraft({ ...key, draft: d }).then(
      () => {
        if (revision.current === token && d) setSaved(t.draftSaved);
      },
      (e) => {
        if (revision.current === token) {
          setError(e);
          toast(problem(e));
        }
      },
    );
  };
  return {
    draft,
    save,
    update: (patch: Partial<ForgeDraft>) => save({ ...draft, ...patch }),
    saved,
    error,
    pending: !q.data ? <Pending {...q} /> : null,
  };
}
export function Write({
  task,
  items,
  apply,
  purpose = "commit",
  context,
  disabled,
}: {
  task: Task;
  items: Item[];
  apply: (s: string) => void;
  purpose?: "commit" | "pull_request";
  disabled?: boolean;
  context?: { titles: string[]; template?: string; tip?: string };
}) {
  const { engine, git } = useClient();
  const { settings } = useSettings();
  const prefs = gitPreferences(settings, task.projectDir);
  const [show, setShow] = useState(false),
    [draft, setDraft] = useState(""),
    [local, setLocal] = useState(false),
    [reason, setReason] = useState(""),
    [done, setDone] = useState(false);
  const { busy, run, error } = useAction();
  const key = JSON.stringify([items, context?.tip, prefs]);
  useEffect(() => {
    if (key) setShow(false);
  }, [key]);
  function refresh() {
    setShow(true);
    void run(async () => {
      const sample =
        purpose === "commit" && prefs.style === "project"
          ? await git
              .writingContext({ workDir: task.workDir, history: true })
              .catch(() => undefined)
          : context;
      const result = await generate(engine, task.projectDir, purpose, items, prefs, sample);
      setDraft(result.text);
      setLocal(result.local);
      setReason("reason" in result ? writingProblem(result.reason) : "");
      setDone(true);
    });
  }
  return (
    <>
      <Button size="sm" onClick={refresh} disabled={disabled || busy || !items.length}>
        <Icon name="spark" size="s" />
        {purpose === "commit" ? t.writeCommit : t.writePull}
      </Button>
      {show && (
        <Dialog label={t.proposal} close={() => setShow(false)} busy={busy} error={error}>
          {done && (
            <>
              {local && (
                <p>
                  {reason}
                  {draft ? t.fileFallback : t.noFiles}
                </p>
              )}
              <textarea
                aria-label={t.proposal}
                className="fld"
                rows={6}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="bs">
                <Button disabled={busy} onClick={refresh}>
                  {t.again}
                </Button>
                <Button
                  disabled={busy || !draft.trim() || credential.test(draft)}
                  kind="primary"
                  onClick={() => {
                    apply(draft);
                    setShow(false);
                  }}
                >
                  {t.replace}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
