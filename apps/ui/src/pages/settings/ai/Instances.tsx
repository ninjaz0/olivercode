import type { AppClient, ModelChoice, SetupAgent, SetupModel } from "@olivercode/contracts";
import { projectKey, textAgentId } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { useApp } from "../../../app/store.ts";
import { permissions } from "../../../composer/text.ts";
import { Button, Icon, IconButton, Segmented, Toggle } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { useServices } from "../../../writing/models.ts";
import { w as writing } from "../../../writing/text.ts";
import { ErrorLine } from "./controls.tsx";
import { copy, problem } from "./text.ts";
import type { View } from "./useSetup.ts";

type Props = { view: View; agent: SetupAgent };
type Impact = Awaited<ReturnType<AppClient["setup"]["loginImpact"]>>;
export function Accounts({
  agent,
  view,
  edit,
  select,
}: { edit: () => void; select: (id: string) => void } & Props) {
  const { setup } = useClient();
  const id = agent.agentId;
  const [add, setAdd] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(!agent.canIsolate);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [impact, setImpact] = useState<Impact>();
  const others =
    view.agents
      ?.filter((a) => a.loginGroupId && a.loginGroupId === agent.loginGroupId && a.agentId !== id)
      .map((a) => a.name) ?? [];
  const title =
    agent.loginScope === "unknown"
      ? copy.loginUnknownScope
      : others.length
        ? copy.sharedWith(others.join("、"))
        : agent.loginScope === "separate"
          ? copy.separate
          : copy.groupDefault;
  const close = () => {
    if (!pending) {
      setAdd(false);
      setImpact(undefined);
      setError("");
    }
  };
  async function save() {
    if (!name.trim() || pending) return;
    setPending(true);
    setError("");
    try {
      const a = await setup.addAccount({
        driverId: agent.driverId ?? id,
        name: name.trim(),
        shareWith: shared ? id : undefined,
      });
      setAdd(false);
      select(a.agentId);
      void view.inspect(a);
    } catch (e) {
      setError(problem(e, copy.failedSave));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <div className="sr">
        <span className="ai-limit">{title}</span>
        <span className="v">
          <Button
            size="sm"
            disabled={view.busy.has(id)}
            onClick={() =>
              void view.act(id, copy.checking, copy.failedLoad, async () =>
                setImpact(await setup.loginImpact({ agentId: id })),
              )
            }
          >
            {copy.impact}
          </Button>
        </span>
      </div>
      <div className="sr">
        <span className="v">
          {agent.source === "builtin" && agent.driverId && (
            <Button size="sm" onClick={() => setAdd(true)}>
              {copy.accountAdd}
            </Button>
          )}
          <Button size="sm" onClick={edit}>
            {copy.keyLogin}
          </Button>
        </span>
      </div>
      {add && (
        <Sheet label={copy.accountAdd} width={420} className="ai-sheet" onClose={close}>
          <h3>{copy.accountAdd}</h3>
          <form
            className="ai-form"
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label className="fg">
              <span>{copy.name}</span>
              <input
                value={name}
                placeholder={agent.name}
                className="fld"
                disabled={pending}
                required
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {agent.canIsolate && (
              <Segmented
                label={copy.account}
                options={[
                  { value: "separate", label: copy.separate },
                  { value: "shared", label: copy.shared },
                ]}
                value={shared ? "shared" : "separate"}
                onChange={(v) => setShared(v === "shared")}
              />
            )}
            <span className="k2">
              {!agent.canIsolate ? copy.sharedOnly : shared ? copy.sharedHint : copy.accountHint}
            </span>
            <ErrorLine message={error} />
            <div className="bs">
              <Button size="lg" disabled={pending} onClick={close}>
                {copy.cancel}
              </Button>
              <Button size="lg" kind="primary" type="submit" disabled={pending || !name.trim()}>
                {pending ? copy.saving : copy.add}
              </Button>
            </div>
          </form>
        </Sheet>
      )}
      {impact && (
        <Sheet label={copy.affected} className="ai-sheet" onClose={close}>
          <h3>{copy.affected}</h3>
          <span className="k2">{title}</span>
          <div className="ai-rows">
            {!impact.tasks.length ? (
              <div className="pk">{copy.noTasks}</div>
            ) : (
              impact.tasks.map((t) => (
                <div className="pk" key={t.taskId}>
                  <span className="ai-limit">{t.title}</span>
                  {t.busy && <span className="rd">{copy.busyTask}</span>}
                </div>
              ))
            )}
          </div>
          {!!impact.tasks.length && <p>{copy.accountWarning}</p>}
          <div className="bs">
            <Button size="lg" kind="primary" onClick={close}>
              {copy.done}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

function description(m: SetupModel) {
  return [
    m.id !== m.name ? m.id : undefined,
    copy.origin[m.verification],
    m.checkedAt ? new Date(m.checkedAt).toLocaleString("zh-CN") : undefined,
    m.projectDir,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function Models({ agent, view }: Props) {
  const { setup } = useClient();
  const { settings, update } = useSettings();
  const id = agent.agentId;
  const items = agent.models ?? [];
  const visible = items.filter(
    (m) => !m.hidden && (m.verification === "reported" || m.verification === "selected"),
  );
  const busy = view.busy.has(id);
  const [editing, setEditing] = useState<SetupModel | null>();
  const [modelId, setModelId] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const start = (m: SetupModel | null) => {
    setError("");
    setEditing(m);
    setLabel(m?.label ?? "");
    setModelId(m?.id ?? "");
  };
  const choices = items.map(({ id, label, hidden, favorite }) => ({ id, label, hidden, favorite }));
  const save = async (models: ModelChoice[], defaultModelId?: string | null) => {
    await view.configure({ agentId: id, models, defaultModelId });
    // Drop an old global override only for the account being edited.
    if (
      settings.newTask.agentId === id &&
      settings.newTask.modelId &&
      (defaultModelId !== undefined ||
        models.some((m) => m.hidden && m.id === settings.newTask.modelId))
    ) {
      const { modelId: _, ...newTask } = settings.newTask;
      await update({ newTask });
    }
  };
  const apply = (models: ModelChoice[], defaultId?: string | null) =>
    void view.act(id, copy.saving, copy.failedSave, () => save(models, defaultId));
  function move(i: number, offset: number) {
    const list = [...choices];
    const [item] = list.splice(i, 1);
    if (item) {
      list.splice(i + offset, 0, item);
      apply(list);
    }
  }
  async function submit() {
    if (pending || !modelId.trim()) return;
    const choice = {
      id: modelId.trim(),
      label: label.trim() || undefined,
      hidden: editing?.hidden,
      favorite: editing?.favorite,
    };
    const next = editing
      ? choices.map((m) => (m.id === editing.id ? choice : m))
      : [...choices, choice];
    setPending(true);
    try {
      await save(
        next,
        editing && editing.id !== choice.id && editing.id === selected ? null : undefined,
      );
      setEditing(undefined);
    } catch (e) {
      setError(problem(e, copy.failedSave));
    } finally {
      setPending(false);
    }
  }
  const title = editing ? copy.rename : copy.addModel;
  const trial = (modelId: string) =>
    void view.act(id, copy.testing, copy.failedTest, async () => {
      const a = await setup.testModel({ agentId: id, modelId });
      await view.configure({
        agentId: id,
        models: a.models?.map(({ id, label, hidden, favorite }) => ({
          id,
          label,
          hidden,
          favorite,
        })),
      });
    });
  const selected =
    agent.defaultModelId ??
    (settings.newTask.agentId === id ? settings.newTask.modelId : undefined);
  return (
    <>
      <h5 className="f ai-gap">
        {copy.models}
        <IconButton
          label={copy.refreshModel}
          size="sm"
          disabled={busy}
          icon="reload"
          onClick={() => void view.inspect(agent)}
        />
      </h5>
      <div className="gp">
        {items.length > 0 ? (
          <div className="sr">
            <span>
              {copy.modelDefault}
              <small>{copy.currentOnly}</small>
            </span>
            <span className="v">
              <select
                aria-label={copy.modelDefault}
                className="fld sm ai-select"
                disabled={busy}
                value={selected ?? ""}
                onChange={(e) => apply(choices, e.target.value || null)}
              >
                <option value="">{copy.useOriginal}</option>
                {selected && !visible.some((m) => m.id === selected) && (
                  <option disabled value={selected}>
                    {selected} · {copy.origin.stale}
                  </option>
                )}
                {visible.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
          </div>
        ) : (
          <div className="sr k3">{copy.noModels}</div>
        )}
        {visible.length > 0 && (
          <div className="sr">
            <span>
              备用模型<small>仅在本账号默认型号不在可用列表时使用，不会换账号。</small>
            </span>
            <span className="v">
              <select
                aria-label="备用模型"
                className="fld sm ai-select"
                disabled={busy}
                value={agent.fallbackModelId ?? ""}
                onChange={(e) => {
                  const fallbackModelId = e.target.value || null;
                  void view.act(id, copy.saving, copy.failedSave, () =>
                    view.configure({ agentId: id, fallbackModelId }),
                  );
                }}
              >
                <option value="">不使用</option>
                {visible.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
          </div>
        )}
        {items.map((m, i) => (
          <div className="sr" key={m.id}>
            <span className="ai-limit">
              {m.name}
              <small>{description(m)}</small>
            </span>
            <span className="v">
              <button
                type="button"
                className="ai-favorite"
                aria-pressed={!!m.favorite}
                aria-label={(m.favorite ? "取消收藏 " : "收藏 ") + m.name}
                title="收藏的模型在输入框里优先显示"
                disabled={busy}
                onClick={() =>
                  apply(choices.map((c) => (c.id === m.id ? { ...c, favorite: !c.favorite } : c)))
                }
              >
                {m.favorite ? "★" : "☆"}
              </button>
              {m.verification === "pending" && (
                <Button
                  size="sm"
                  disabled={busy}
                  title={copy.trialHint}
                  onClick={() => trial(m.id)}
                >
                  {copy.trial}
                </Button>
              )}
              <IconButton
                icon="up"
                size="sm"
                disabled={busy || i === 0}
                label={copy.moveUp(m.name)}
                onClick={() => move(i, -1)}
              />
              <IconButton
                icon="up"
                size="sm"
                className="ai-down"
                disabled={busy || i === items.length - 1}
                label={copy.moveDown(m.name)}
                onClick={() => move(i, 1)}
              />
              <Button size="sm" disabled={busy} onClick={() => start(m)}>
                {copy.edit}
              </Button>
              <Toggle
                checked={!m.hidden}
                label={copy.show(m.name)}
                onChange={(checked) => {
                  if (!busy)
                    apply(
                      choices.map((c) => (c.id === m.id ? { ...c, hidden: !checked } : c)),
                      !checked && selected === m.id ? null : undefined,
                    );
                }}
              />
            </span>
          </div>
        ))}
        <div className="sr">
          <span className="v">
            <Button size="sm" disabled={busy} onClick={() => start(null)}>
              <Icon name="plus" size="xs" />
              {copy.addModel}
            </Button>
          </span>
        </div>
      </div>
      {editing !== undefined && (
        <Sheet
          label={title}
          width={420}
          className="ai-sheet"
          onClose={() => {
            if (!pending) setEditing(undefined);
          }}
        >
          <h3>{title}</h3>
          <form
            className="ai-form"
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label className="fg">
              <span>{copy.modelId}</span>
              <input
                className="fld m"
                value={modelId}
                required
                maxLength={256}
                readOnly={editing?.source === "local"}
                onChange={(e) => setModelId(e.target.value)}
              />
            </label>
            <label className="fg">
              <span>{copy.modelName}</span>
              <input
                className="fld"
                value={label}
                placeholder={modelId}
                maxLength={128}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            {!editing && <span className="k2">{copy.trialHint}</span>}
            <ErrorLine message={error} />
            <div className="bs">
              {editing?.source === "manual" && (
                <Button
                  kind="danger"
                  disabled={pending}
                  onClick={() => {
                    apply(
                      choices.filter((c) => c.id !== editing.id),
                      selected === editing.id ? null : undefined,
                    );
                    setEditing(undefined);
                  }}
                >
                  {copy.remove}
                </Button>
              )}
              <Button size="lg" disabled={pending} onClick={() => setEditing(undefined)}>
                {copy.cancel}
              </Button>
              <Button size="lg" kind="primary" type="submit" disabled={pending || !modelId.trim()}>
                {pending ? copy.saving : copy.save}
              </Button>
            </div>
          </form>
        </Sheet>
      )}
    </>
  );
}

export function UpdateRows({ view }: { view: View }) {
  const p = view.updates;
  if (!p) return null;
  return (
    <>
      <h5>{copy.update}</h5>
      <div className="gp">
        <div className="sr">
          <span>
            {copy.notify}
            <small>{copy.notifyHint}</small>
          </span>
          <span className="v">
            <Toggle
              checked={p.notify}
              label={copy.notify}
              onChange={(notify) => void view.preferences({ ...p, notify })}
            />
          </span>
        </div>
        <div className="sr">
          <span>
            空闲时自动更新<small>仅更新由 OliverCode 安装、位置和程序都没变的助手。</small>
          </span>
          <span className="v">
            <Toggle
              label="空闲时自动更新"
              checked={!!p.automatic}
              onChange={(automatic) => void view.preferences({ ...p, automatic })}
            />
          </span>
        </div>
        <div className="sr">
          {copy.interval}
          <span className="v">
            <Segmented
              size="sm"
              label={copy.interval}
              value={p.minutes}
              options={copy.frequency}
              onChange={(minutes) => void view.preferences({ ...p, minutes })}
            />
          </span>
        </div>
      </div>
      <ErrorLine message={view.errors.get("updates")} />
    </>
  );
}

export function ProjectAgents({ view }: { view: View }) {
  const { settings, update, permissionCeiling } = useSettings();
  const projects = useApp((s) => s.projects);
  const available = Array.from(projects.values()).filter((p) => !p.missing);
  const [folder, chooseFolder] = useState("");
  const project = available.find((p) => p.projectDir === folder) ?? available[0];
  const path = project?.projectDir ?? "";
  const map = settings.projectAllowedAgents ?? {};
  const key = projectKey(map, path);
  const ids = map[key];
  const services = useServices().result ?? [];
  const agents = [
    ...(view.agents ?? []),
    ...services.map((s) => ({
      agentId: textAgentId(s.serviceId),
      name: `${writing.group} · ${s.name}`,
    })),
  ];
  const save = (scope: string[] | undefined) => {
    const next = { ...map };
    if (scope) next[key] = scope;
    else delete next[key];
    void view.act("projectAI", copy.saving, copy.failedSave, () =>
      update({ projectAllowedAgents: next }),
    );
  };
  const [chars, setChars] = useState<string>();
  const valid = chars !== undefined && /^\d{1,5}$/.test(chars) && Number(chars) <= 32000;
  return (
    <>
      <h5>添加与检查</h5>
      <div className="gp">
        <div className="sr">
          <span>添加 AI 时先打开</span>
          <span className="v">
            <select
              className="fld sm ai-select"
              aria-label="添加 AI 时先打开"
              value={settings.aiInstallSource ?? "vendors"}
              onChange={(e) => {
                const aiInstallSource = e.target.value as "vendors" | "registry" | "local";
                void view.act("projectAI", copy.saving, copy.failedSave, () =>
                  update({ aiInstallSource }),
                );
              }}
            >
              <option value="vendors">厂商列表</option>
              <option value="registry">ACP 目录</option>
              <option value="local">本机命令</option>
            </select>
          </span>
        </div>
        {(["foreground", "hidden"] as const).map((scope) => {
          const label = scope === "foreground" ? "前台检查程序状态" : "后台检查程序状态";
          return (
            <div key={scope} className="sr">
              <span>
                {label}
                <small>只在专用目录里运行已启用程序的 --version，不启动会话。</small>
              </span>
              <span className="v">
                <select
                  className="fld sm ai-select"
                  aria-label={label}
                  value={settings.aiHealth?.[scope] ?? 0}
                  onChange={(e) => {
                    const aiHealth = {
                      foreground: 0,
                      hidden: 0,
                      ...settings.aiHealth,
                      [scope]: Number(e.target.value),
                    };
                    void view.act("projectAI", copy.saving, copy.failedSave, () =>
                      update({ aiHealth }),
                    );
                  }}
                >
                  <option value="0">关闭</option>
                  {[5, 15, 30, 60].map((n) => (
                    <option value={n} key={n}>
                      每 {n} 分钟
                    </option>
                  ))}
                </select>
              </span>
            </div>
          );
        })}
      </div>
      <h5>会话与项目</h5>
      <div className="gp">
        {permissionCeiling && permissionCeiling !== "all" && (
          <div className="sr">
            组织允许的最高权限<span className="v">{permissions[permissionCeiling][0]}</span>
          </div>
        )}
        <div className="sr">
          <span>
            交接历史字数<small>最多 32,000 字。填 0 只发送本次请求，保留本地记录。</small>
          </span>
          <span className="v">
            <input
              className="fld sm ai-number"
              aria-label="交接历史字数"
              type="number"
              min="0"
              max="32000"
              value={chars ?? settings.handoffChars ?? 12000}
              onChange={(e) => setChars(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!valid || view.busy.has("projectAI")}
              onClick={() =>
                void view.act("projectAI", copy.saving, copy.failedSave, async () => {
                  await update({ handoffChars: Number(chars) });
                  setChars(undefined);
                })
              }
            >
              保存字数
            </Button>
          </span>
        </div>
        {project && (
          <>
            <div className="sr">
              <span>
                项目可用的 AI<small>关闭后，这个项目的下一次请求会停下，不会换用其他账号。</small>
              </span>
              <span className="v">
                <select
                  className="fld sm ai-select"
                  aria-label="选择项目"
                  value={path}
                  onChange={(e) => chooseFolder(e.target.value)}
                >
                  {available.map((p) => (
                    <option key={p.projectDir} value={p.projectDir}>
                      {p.projectDir}
                    </option>
                  ))}
                </select>
              </span>
            </div>
            <div className="sr">
              <span>
                允许全部账号<small>也允许以后添加的账号</small>
              </span>
              <span className="v">
                <Toggle
                  checked={!ids}
                  label="允许全部账号"
                  onChange={(v) => save(v ? undefined : agents.map((a) => a.agentId))}
                />
              </span>
            </div>
            {ids &&
              agents.map((a) => (
                <div key={a.agentId} className="sr">
                  <span className="ai-limit">{a.name}</span>
                  <span className="v">
                    <Toggle
                      checked={ids.includes(a.agentId)}
                      label={"允许使用 " + a.name}
                      onChange={(v) =>
                        save(v ? [...ids, a.agentId] : ids.filter((id) => id !== a.agentId))
                      }
                    />
                  </span>
                </div>
              ))}
          </>
        )}
      </div>
      <ErrorLine message={view.errors.get("projectAI")} />
    </>
  );
}

export function InstancePreferences({ view, agent }: Props) {
  const { setup } = useClient();
  const { settings, update } = useSettings();
  const id = agent.agentId;
  const busy = view.busy.has(id);
  const methods = view.engineAgents.get(id)?.status.loginMethods ?? [];
  const [timeout, setTimeoutValue] = useState<string>();
  const [reset, setReset] = useState(false);
  const save = (patch: Omit<Parameters<typeof setup.configure>[0], "agentId">) =>
    void view.act(id, copy.saving, copy.failedSave, async () => {
      if (patch.reset) {
        await view.configure({ agentId: id, ...patch });
        if (settings.newTask.agentId === id) {
          const { modelId: _, ...next } = settings.newTask;
          await update({ newTask: { ...next, options: {} } });
        }
        setReset(false);
      } else await setup.configure({ agentId: id, ...patch });
      setTimeoutValue(undefined);
    });
  const value = Number(timeout);
  return (
    <>
      <div className="sr">
        <span>
          账号颜色<small>在 AI 列表里区分同名账号</small>
        </span>
        <span className="v">
          {agent.color && <span className="ai-color" data-color={agent.color} />}
          <select
            className="fld sm ai-select"
            aria-label="账号颜色"
            disabled={busy}
            value={agent.color ?? ""}
            onChange={(e) => save({ color: e.target.value as SetupAgent["color"] })}
          >
            <option value="" disabled>
              未指定
            </option>
            <option value="blue">蓝色</option>
            <option value="green">绿色</option>
            <option value="orange">橙色</option>
            <option value="purple">紫色</option>
            <option value="gray">灰色</option>
          </select>
        </span>
      </div>
      <div className="sr">
        <span>
          等待程序响应<small>连接和设置请求可等 5 至 600 秒，不限制回答时长。</small>
        </span>
        <span className="v">
          <input
            type="number"
            min="5"
            max="600"
            className="fld sm ai-number"
            placeholder="默认"
            aria-label="等待程序响应秒数"
            value={timeout ?? agent.timeoutSeconds ?? ""}
            onChange={(e) => setTimeoutValue(e.target.value)}
          />
          秒
          <Button
            size="sm"
            disabled={busy || !Number.isInteger(value) || value < 5 || value > 600}
            onClick={() => save({ timeoutSeconds: value })}
          >
            保存
          </Button>
        </span>
      </div>
      {(methods.length > 0 || agent.loginMethod) && (
        <div className="sr">
          <span>
            登录方式<small>只列出本机已提供的登录方式</small>
          </span>
          <span className="v">
            <select
              className="fld sm ai-select"
              aria-label="登录方式"
              value={agent.loginMethod ?? "default"}
              disabled={busy}
              onChange={(e) => save({ loginMethod: e.target.value })}
            >
              <option value="default">按程序默认</option>
              {agent.terminalLogin && <option value="terminal">在终端登录</option>}
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
              {agent.loginMethod &&
                !["default", "terminal"].includes(agent.loginMethod) &&
                !methods.some((m) => m.id === agent.loginMethod) && (
                  <option value={agent.loginMethod} disabled>
                    原方式暂不可用
                  </option>
                )}
            </select>
          </span>
        </div>
      )}
      {agent.source === "builtin" && (
        <div className="sr">
          <span>
            恢复默认设置<small>保留账号的登录目录与任务记录</small>
          </span>
          <span className="v">
            <Button size="sm" disabled={busy} onClick={() => setReset(true)}>
              恢复默认
            </Button>
          </span>
        </div>
      )}
      {reset && (
        <Sheet
          label="恢复默认设置"
          width={410}
          className="ai-sheet"
          onClose={() => setReset(false)}
        >
          <h3>恢复 {agent.name} 的默认设置？</h3>
          <p>将自动查找程序，删除已填变量、模型偏好和自定义参数，重设颜色、超时及登录方式。</p>
          {agent.envNames.length > 0 && <p className="m ai-limit">{agent.envNames.join("、")}</p>}
          <div className="bs">
            <Button disabled={busy} onClick={() => setReset(false)}>
              取消
            </Button>
            <Button kind="danger" disabled={busy} onClick={() => save({ reset: true })}>
              恢复默认
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
