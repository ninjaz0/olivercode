import type {
  AgentStatus,
  AppSettings,
  ConfigOption,
  PermissionMode,
  Quota,
  Settings,
} from "@olivercode/contracts";
import { limitPermission } from "@olivercode/contracts";
import { Fragment } from "react";
import { agentName } from "../app/agents.ts";
import { go } from "../app/route.ts";
import { useApp } from "../app/store.ts";
import { Icon, Meter, Segmented, Toggle } from "../kit/basic.tsx";
import { ContextLink } from "../pages/task/ContextSheet.tsx";
import { participant, variant } from "./launch.ts";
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
  allowed,
  agentId,
  mode,
  onChoose,
  multi,
  swap = false,
}: {
  allowed?: readonly string[];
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
        .filter(
          ({ status }) =>
            usable(status) &&
            (!allowed || allowed.includes(status.agentId)) &&
            (!swap || status.agentId !== agentId),
        )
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
                ? {
                    role: "checkbox",
                    "aria-checked": multi.some((key) => participant(key).agentId === id),
                  }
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
function ModelSelection({ multi, onChoose }: { multi: string[]; onChoose: (key: string) => void }) {
  const agents = useApp((s) => s.agents);
  const selected = new Set(multi.map((k) => participant(k).agentId));
  return (
    <>
      {[...selected].map((id) => {
        const status = agents.get(id)?.status;
        if (!status || !usable(status) || status.models.length < 2) return null;
        return (
          <div key={id}>
            <div className="lab">{agentName(id)}</div>
            {status.models.map((m, i) => {
              const key = variant(id, m.id);
              return (
                <button
                  className="mi"
                  type="button"
                  key={key}
                  aria-pressed={multi.includes(key) || (i === 0 && multi.includes(id))}
                  onClick={() => onChoose(key)}
                >
                  <span className="cb">
                    <Icon name="check" />
                  </span>
                  <span className="el" title={m.name}>
                    {m.name}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
export function AgentChoices({
  allowed,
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
  allowed?: readonly string[];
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
        <AgentMenu
          allowed={allowed}
          multi={multi}
          agentId={agentId}
          mode={mode}
          onChoose={onAgent}
        />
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
              <ModelSelection
                multi={
                  allowed ? multi.filter((k) => allowed.includes(participant(k).agentId)) : multi
                }
                onChoose={onAgent}
              />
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
                          data-model-choice={o.category === "model" ? o.id : undefined}
                          onKeyDown={(e) => {
                            if (
                              o.category !== "model" ||
                              !["ArrowLeft", "ArrowRight"].includes(e.key)
                            )
                              return;
                            e.preventDefault();
                            e.stopPropagation();
                            const buttons = Array.from(
                              e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                                "button[data-model-choice]",
                              ) ?? [],
                            ).filter((b) => b.dataset.modelChoice === o.id);
                            buttons[
                              (i + (e.key === "ArrowLeft" ? -1 : 1) + buttons.length) %
                                buttons.length
                            ]?.focus();
                          }}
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
  ceiling,
  plan,
  onPlan,
  value,
  auto,
  onChange,
}: {
  ceiling?: PermissionMode;
  plan?: boolean;
  onPlan?: (enabled: boolean) => void;
  value: PermissionMode;
  auto: boolean;
  onChange: (mode: PermissionMode) => void;
}) {
  return (
    <>
      {ceiling && ceiling !== "all" && (
        <small className="mi k3">组织允许的最高权限为{permissions[ceiling][0]}</small>
      )}
      {(Object.keys(permissions) as PermissionMode[])
        .filter((k) => (k !== "auto" || auto) && limitPermission(k, ceiling) === k)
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
  attached,
  used,
  size,
  compact,
  inactive,
  onChange,
}: {
  attached?: boolean;
  used: number;
  size: number;
  compact: boolean;
  inactive: boolean;
  onChange: (action: "compact" | "clear_context" | "disconnect") => void;
}) {
  return (
    <>
      {size > 0 && (
        <div className="oc-context">
          <div className="f n">
            <b>{words.context}</b>
            <span className="sp" />
            {used.toLocaleString()} / {size.toLocaleString()}
          </div>
          <Meter percent={(100 * used) / size} />
        </div>
      )}
      <ContextLink />
      {inactive && (
        <>
          <div className="sep" />
          {compact && (
            <button type="button" className="mi" onClick={() => onChange("compact")}>
              <Icon name="box" />
              {words.compact}
            </button>
          )}
          {attached && (
            <button type="button" className="mi" onClick={() => onChange("disconnect")}>
              <Icon name="reload" />
              <span>
                断开当前 AI 会话<small className="k3">保留记录，下次发送时带上交接</small>
              </span>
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
