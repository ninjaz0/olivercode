import { useCallback } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp } from "../../app/store.ts";
import { Icon } from "../../kit/basic.tsx";
import { account, summary } from "./ai/controls.tsx";
import { copy, networkText } from "./ai/text.ts";
import { group, item } from "./Controls.tsx";
import { shared } from "./text.ts";
import { useRead } from "./useAction.ts";

// Search uses the setup inventory. Mounting the settings screen just to index it
// would also inspect every installed program and trigger login-status checks.
export function useAiResults(active: boolean, open: (section: string) => void) {
  const { setup } = useClient();
  const agents = useApp((s) => s.agents);
  const { result, retry } = useRead(
    useCallback(() => setup.status({}), [setup]),
    active,
  );
  if (!active) return [];
  function link(target: string, label: string, hint: string, ...keywords: string[]) {
    const row = item(
      label,
      <button type="button" className="sr" onClick={() => open(target)}>
        <span>
          {label}
          {hint && <small>{hint}</small>}
        </span>
        <span className="v">
          <Icon name="cr" />
        </span>
      </button>,
      hint,
      ...keywords,
    );
    return { ...row, id: target, target };
  }
  const rows = (result?.agents ?? []).flatMap((agent) => {
    const { agentId, state, name } = agent;
    if (
      (agentId === "buddy" || agentId === "trae") &&
      state === "missing" &&
      !agent.pathChosen &&
      !result?.installs?.some((run) => run.agentId === agentId)
    )
      return [];
    const status = agents.get(agentId)?.status;
    const ready = state === "ready" && agent.enabled;
    const hint = [summary(agent, status), ready && account(status)].filter(Boolean).join(" · ");
    return [
      link(
        `ai/agent/${agentId}`,
        name,
        hint,
        agentId,
        copy.manage(name),
        copy.program,
        copy.version,
        copy.check,
        copy.location,
        agent.path ?? "",
        copy.args,
        copy.environment,
        ...agent.envNames,
        agent.source === "custom" ? copy.remove : copy.install,
        copy.update,
        ...(ready
          ? [
              copy.login,
              copy.logout,
              copy.account,
              copy.quota,
              copy.usedQuota,
              copy.refresh,
              copy.newTask,
              copy.model,
              ...(status?.models.map((model) => model.name) ?? []),
              ...(status?.configOptions.map((option) => option.name) ?? []),
            ]
          : []),
      ),
    ];
  });
  return [
    group(
      "",
      ...rows,
      link(
        "addai",
        copy.addAi,
        "",
        copy.byCommand,
        copy.more,
        copy.custom,
        copy.addAi.replaceAll(" ", ""),
      ),
      link("ai", networkText.title, "", "VPN Clash HTTP SOCKS PAC 连不上 超时 上网"),
      ...(result === null
        ? [
            item(
              copy.failedLoad,
              <button type="button" className="sr" onClick={retry}>
                <span>{copy.failedLoad}</span>
                <span className="v">{shared.retry}</span>
              </button>,
            ),
          ]
        : []),
    ),
  ];
}
