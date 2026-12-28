import type { AppClient, ModelChoice, SetupAgent, SetupModel } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { Button, Icon, IconButton, Segmented, Toggle } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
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
  const choices = items.map(({ id, label, hidden }) => ({ id, label, hidden }));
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
    };
    const next = editing
      ? choices.map((m) => (m.id === choice.id ? choice : m))
      : [...choices, choice];
    setPending(true);
    try {
      await save(next);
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
        models: a.models?.map(({ id, label, hidden }) => ({ id, label, hidden })),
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
        {items.map((m, i) => (
          <div className="sr" key={m.id}>
            <span className="ai-limit">
              {m.name}
              <small>{description(m)}</small>
            </span>
            <span className="v">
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
                readOnly={!!editing}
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
