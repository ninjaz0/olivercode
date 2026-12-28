import type { GitHook } from "@olivercode/contracts";
import { useCallback } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { clean, Pending, useAction, useRead, Window } from "./shared.tsx";
import { gitText as t } from "./text.ts";

export type Choice = "run" | "remember" | "skip" | undefined;
export function required(hooks?: GitHook[], choice?: Choice) {
  return !choice && hooks?.some((h) => !h.approved);
}
export function Scripts({
  hooks,
  choice,
  setChoice,
  busy,
}: {
  hooks?: GitHook[];
  choice: Choice;
  setChoice: (choice: Choice) => void;
  busy: boolean;
}) {
  if (!hooks?.length) return null;
  return (
    <div className="gp oc-git-scripts">
      <div className="oc-git-notice am">{t.scriptNotice}</div>
      {hooks.map((h) => (
        <details key={h.digest}>
          <summary>
            {clean(h.name)} · {clean(h.path)} {h.approved && t.approved}
          </summary>
          {[h, ...h.dependencies].map((file) => (
            <div key={file.path}>
              <b className="m">{clean(file.path)}</b>
              <pre>{file.content}</pre>
            </div>
          ))}
        </details>
      ))}
      <select
        className="fld sm"
        aria-label={t.scriptDecision}
        disabled={busy}
        value={choice ?? ""}
        onChange={(e) => setChoice((e.target.value as Choice) || undefined)}
      >
        <option value="">{hooks.every((h) => h.approved) ? t.runSaved : t.scriptDecision}</option>
        <option value="run">{t.runOnce}</option>
        <option value="remember">{t.remember}</option>
        <option value="skip">{t.skipOnce}</option>
      </select>
      {choice === "skip" && (
        <p className="am">
          {t.skipped} · {hooks.map((h) => h.name).join("、")}
        </p>
      )}
    </div>
  );
}
export function Permissions({ close }: { close: () => void }) {
  const { git } = useClient();
  const list = useRead(useCallback(() => git.permissions({}), [git]));
  const action = useAction();
  return (
    <Window title={t.permissions} close={close} error={action.error} busy={action.busy}>
      {!list.data ? (
        <Pending {...list} />
      ) : list.data.permissions.length ? (
        list.data.permissions.map((p) => (
          <div className="sr" key={p.id}>
            <span className="sp m">{clean(p.name)}</span>
            <Button
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await git.revoke({ id: p.id });
                  list.retry();
                })
              }
            >
              {t.revoke}
            </Button>
          </div>
        ))
      ) : (
        <p>{t.noPermissions}</p>
      )}
    </Window>
  );
}
