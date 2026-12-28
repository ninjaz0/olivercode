import type { GitConnection } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { clean, version } from "./shared.tsx";
import { gitText as t } from "./text.ts";

type Choice = "once" | "remember" | "anonymous" | "saved";
export function useConnection(url: string, busy: boolean) {
  const { git } = useClient();
  const [state, set] = useState<{ url: string; plan: GitConnection; choice?: Choice }>();
  const current = state?.url === url ? state : undefined;
  const plan = current?.plan;
  const reset = () => set(undefined);
  return {
    reset,
    blocked: !!current && !current.choice,
    async ask(actionId: string) {
      const info = plan ?? (await git.connection({ url, actionId }));
      if (!info.helper) return undefined;
      const choice = current?.choice ?? (info.approved ? "saved" : undefined);
      if (!choice) {
        set({ url, plan: info });
        return null;
      }
      reset();
      return { ...version(info), choice };
    },
    prompt: plan && (
      <div className="gp oc-git-scripts">
        <b className="m">
          {clean(plan.host)} · {clean(plan.helper ?? "")}
        </b>
        <p className="am">{plan.method === "ssh" ? t.verifyHost : t.existingLogin}</p>
        {plan.fingerprints.map((fp) => (
          <div className="m" key={fp}>
            {fp}
          </div>
        ))}
        <select
          className="fld sm"
          aria-label={t.accessChoice}
          disabled={busy}
          value={current.choice ?? ""}
          onChange={(e) => set({ url, plan, choice: (e.target.value as Choice) || undefined })}
        >
          <option value="">{t.accessChoice}</option>
          <option value="once">{t.once}</option>
          <option value="remember">{t.trustHost}</option>
          {plan.method === "https" && <option value="anonymous">{t.anonymous}</option>}
        </select>
      </div>
    ),
  };
}
