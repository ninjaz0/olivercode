import type {
  AgentStatus,
  AppSettings,
  ConfigOption,
  PermissionMode,
  Quota,
  Settings,
} from "@olivercode/contracts";
import { Fragment } from "react";
import { agentName } from "../app/agents.ts";
import { go } from "../app/route.ts";
import { useApp } from "../app/store.ts";
import { Icon, Meter, Segmented, Toggle } from "../kit/basic.tsx";
import { agentIcon, choices, percent, selected } from "./model.ts";
import { permissions, words } from "./text.ts";

export function quotaLabel(quota: Quota, mode: AppSettings["quotaDisplay"]) {
  const used = percent(quota);
  if (used === undefined) return words.unknown;
  return mode === "left" ? `${words.left} ${100 - used}%` : `${words.used} ${used}%`;
}
export function usable(s: AgentStatus) {
  return s.installed !== false && s.login !== "unauthenticated";
}
export function AgentMenu({
  agentId,
  mode,
  onChoose,
  multi,
  swap = false,
}: {
  agentId?: string;
  mode: AppSettings["quotaDisplay"];
  onChoose: (id: string) => void;
  multi?: string[];
  swap?: boolean;
}) {
  const agents = useApp((s) => s.agents);
  return (
    <>
      {Array.from(agents.values())
        .filter((a) => usable(a.status) && (!swap || a.status.agentId !== agentId))
        .map(({ status, quota }) => {
          const id = status.agentId,
            label = quotaLabel(quota, mode);
          return (
            <button
              type="button"
              className={!multi && id === agentId ? "mi hot" : "mi"}
              key={id}
              onClick={() => onChoose(id)}
              {...(multi
                ? { role: "checkbox", "aria-checked": multi.includes(id) }
                : { "aria-pressed": id === agentId })}
            >
              {multi && (
                <span className="cb">
                  <Icon name="check" />
                </span>
              )}
              <Icon name={agentIcon(id)} />
              {swap ? (
                <>
                  {agentName(id)}
                  <span className="v">{label}</span>
                </>
              ) : (
                <span className="el">
                  <b>{agentName(id)}</b>
                  <small className="k3 t12 n">{label}</small>
                </span>
              )}
            </button>
          );
        })}
    </>
  );
}
export function AgentChoices({
  agentId,
  mode,
  options,
  settings,
  multi,
  onMulti,
  onAgent,
  onChange,
  close,
}: {
  agentId?: string;
  mode: AppSettings["quotaDisplay"];
  options: ConfigOption[];
  settings: Settings;
  multi?: string[];
  onMulti?: (enabled: boolean) => void;
  onAgent: (id: string) => void;
  onChange: (option: ConfigOption, value: string | boolean) => void;
  close: () => void;
}) {
  return (
    <div className={options.length || onMulti ? "oc-agents" : "oc-agent-list"}>
      <div>
        <AgentMenu multi={multi} agentId={agentId} mode={mode} onChoose={onAgent} />
        <div className="sep" />
        <button
          type="button"
          className="mi"
          onClick={() => {
            close();
            go({ page: "settings", section: "ai" });
          }}
        >
          <Icon name="plus" />
          {words.addAgent}
        </button>
      </div>
      {(options.length > 0 || onMulti) && (
        <div>
          {multi ? (
            <>
              <div className="lab">{words.together}</div>
              <div className="oc-multi-info">{words.multiHint}</div>
              {multi.length < 2 && <div className="oc-multi-info am">{words.tooFew}</div>}
            </>
          ) : (
            options.map((o) => {
              if (o.type === "boolean")
                return (
                  <div key={o.id} className="mi">
                    <span className="sp">{o.name}</span>
                    <Toggle
                      label={o.name}
                      checked={Boolean(settings[o.id] ?? o.currentValue)}
                      onChange={(v) => onChange(o, v)}
                    />
                  </div>
                );
              const list = choices(o),
                value = selected(o, settings)?.value ?? o.currentValue;
              const thinking = o.category === "thought_level";
              const name =
                o.category === "model" ? words.model : thinking ? words.thinking : o.name;
              if (!list.length) return null;
              return (
                <Fragment key={o.id}>
                  <div className="lab">{name}</div>
                  {thinking &&
                  list.length <= 4 &&
                  list.every((x) => !x.group && x.name.length <= 3) ? (
                    <Segmented
                      size="sm"
                      label={name}
                      value={value}
                      options={list.map((x) => ({ value: x.value, label: x.name }))}
                      onChange={(v) => onChange(o, v)}
                    />
                  ) : (
                    list.map((x, i) => (
                      <Fragment key={x.value}>
                        {x.group && x.group !== list[i - 1]?.group && (
                          <div className="lab">{x.group}</div>
                        )}
                        <button
                          type="button"
                          className="mi"
                          aria-pressed={x.value === value}
                          onClick={() => onChange(o, x.value)}
                        >
                          {x.name}
                          <span className="sp" />
                          {x.value === value && <Icon name="check" size="s" />}
                        </button>
                      </Fragment>
                    ))
                  )}
                </Fragment>
              );
            })
          )}
          {onMulti && (
            <>
              <div className="sep" />
              <div className="mi">
                <span className="sp">{words.multi}</span>
                <Toggle label={words.multi} checked={!!multi} onChange={onMulti} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
export function PermissionChoices({
  plan,
  onPlan,
  value,
  auto,
  onChange,
}: {
  plan?: boolean;
  onPlan?: (enabled: boolean) => void;
  value: PermissionMode;
  auto: boolean;
  onChange: (mode: PermissionMode) => void;
}) {
  return (
    <>
      {(Object.keys(permissions) as PermissionMode[])
        .filter((k) => k !== "auto" || auto)
        .map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={value === k}
            className="mi oc-permission"
            onClick={() => onChange(k)}
          >
            <span>
              <b>{permissions[k][0]}</b>
              <small className="k3 t12">{permissions[k][1]}</small>
            </span>
            <span className="sp" />
            {value === k && <Icon name="check" />}
          </button>
        ))}
      {onPlan && (
        <>
          <div className="sep" />
          <div className="mi">
            <span className="sp">{words.planToggle}</span>
            <Toggle label={words.planToggle} checked={!!plan} onChange={onPlan} />
          </div>
        </>
      )}
    </>
  );
}
export function ContextChoices({
  used,
  size,
  compact,
  inactive,
  onChange,
}: {
  used: number;
  size: number;
  compact: boolean;
  inactive: boolean;
  onChange: (action: "compact" | "clear_context") => void;
}) {
  return (
    <>
      <div className="oc-context">
        <div className="f n">
          <b>{words.context}</b>
          <span className="sp" />
          {used.toLocaleString()} / {size.toLocaleString()}
        </div>
        <Meter percent={(100 * used) / size} />
      </div>
      {inactive && (
        <>
          <div className="sep" />
          {compact && (
            <button type="button" className="mi" onClick={() => onChange("compact")}>
              <Icon name="box" />
              {words.compact}
            </button>
          )}
          <button type="button" className="mi" onClick={() => onChange("clear_context")}>
            <Icon name="reload" />
            {words.clear}
          </button>
        </>
      )}
    </>
  );
}
