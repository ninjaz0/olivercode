import {
  type Flow,
  FlowDefinition,
  FlowHook,
  type FlowTrigger,
  type IssueBinding,
  limitPermission,
} from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { Dialog } from "../../../app/Dialog.tsx";
import { folderName } from "../../../app/list.ts";
import { go, registerLeaveGuard } from "../../../app/route.ts";
import { useSettings } from "../../../app/settings.tsx";
import { useApp } from "../../../app/store.ts";
import { usable } from "../../../composer/Choices.tsx";
import { Button, Icon, IconButton, Segmented, Spinner, Toggle } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { options } from "../../tools/common.tsx";
import { permissions } from "../../tools/text.ts";
import { cadenceOf, timeFields } from "../model.ts";
import { TimePicker } from "../TimePicker.tsx";
import { Field, Menu, Repository } from "./Common.tsx";
import { HookFields } from "./Hook.tsx";
import { addStep, blankScope, clock, words } from "./model.ts";
import { StepList } from "./StepForm.tsx";
import { failure, triggers, w } from "./text.ts";

function triggerOf(kind: FlowTrigger["kind"]): FlowTrigger {
  switch (kind) {
    case "hook":
      return FlowHook.parse({ kind });
    case "schedule":
      return { kind, catchUp: true, cadence: { kind: "daily", time: "09:00" } };
    case "pull":
      return { kind, scope: blankScope() };
    case "issue":
      return { kind, filter: {} };
    case "manual":
      return { kind };
  }
}
function Issues({
  value,
  dir,
  change,
}: {
  value: Extract<FlowTrigger, { kind: "issue" }>;
  dir: string;
  change: (t: FlowTrigger) => void;
}) {
  const { issues } = useClient();
  const [bindings, set] = useState<IssueBinding[]>([]);
  useEffect(() => {
    let live = true;
    void issues
      .status({})
      .then((r) => {
        if (live) set(r.bindings.filter((b) => b.projectDir === dir));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [dir, issues]);
  const scopes = bindings.flatMap(({ tracker, host, account, scopes }) =>
    scopes.map((scope) => ({ tracker, host, account, scope })),
  );
  const { filter } = value;
  const index = scopes.findIndex(
    (s) =>
      s.tracker === filter.scope?.tracker &&
      s.host === filter.scope.host &&
      s.account === filter.scope.account &&
      s.scope === filter.scope.scope,
  );
  return (
    <div className="sr fl-inline">
      <Field label={w.scope}>
        <Menu
          label={w.scope}
          value={String(index)}
          items={[
            { value: "-1", label: filter.scope && index === -1 ? filter.scope.scope : w.bound },
            ...scopes.map((s, i) => ({ value: String(i), label: `${s.scope} · ${s.account}` })),
          ]}
          onChange={(v) => change({ ...value, filter: { ...filter, scope: scopes[Number(v)] } })}
        />
      </Field>
      <Field label={w.tag}>
        <input
          className="fld sm"
          value={filter.label ?? ""}
          onChange={(e) =>
            change({ ...value, filter: { ...filter, label: e.target.value || undefined } })
          }
        />
      </Field>
      <Field label={w.query}>
        <input
          className="fld sm"
          value={filter.query ?? ""}
          onChange={(e) =>
            change({ ...value, filter: { ...filter, query: e.target.value || undefined } })
          }
        />
      </Field>
    </div>
  );
}
export function FlowEditor({
  flow,
  flows,
  initial,
  close,
  hook,
}: {
  flow?: Flow;
  flows: Flow[];
  initial?: string;
  close: () => void;
  hook: (f: Flow) => void;
}) {
  const client = useClient(),
    toast = useToast();
  const { permissionCeiling } = useSettings();
  const projects = useApp((s) => s.projects),
    agents = useApp((s) => s.agents);
  const folders = [...projects.values()].filter((p) => p.trusted && !p.missing);
  const candidates = [...agents.values()].map((a) => a.status).filter(usable);
  const [dir, setDir] = useState(flow?.projectDir ?? folders[0]?.projectDir ?? "");
  const [value, set] = useState<FlowDefinition>(
    () =>
      flow?.definition ?? {
        version: 1,
        title: "",
        agentId: candidates[0]?.agentId ?? "",
        permission: "ask",
        trigger: triggerOf("manual"),
        steps: [addStep("ai")],
        tags: [],
        concurrency: 1,
      },
  );
  // Text from outside can carry instructions, so it never runs commands unasked.
  const outside = ["issue", "pull", "hook"].includes(value.trigger.kind);
  const permission = outside && value.permission === "all" ? "edit" : value.permission;
  const [enabled, toggle] = useState(flow?.enabled ?? true);
  const [error, report] = useState(""),
    [dirty, mark] = useState(false);
  const [raw, edit] = useState<string>(),
    [remove, deleting] = useState(false);
  const [busy, saving] = useState(false),
    lock = useRef(false);
  const [leave, setLeave] = useState<{ quit: boolean; proceed: () => void }>();
  const [now] = useState(Date.now);
  const [timing, time] = useState(() =>
    timeFields(value.trigger.kind === "schedule" ? value.trigger.cadence : undefined, now),
  );
  const cadence = useMemo(() => cadenceOf(timing, now), [timing, now]);
  const title = flow ? w.edit : w.create;
  function touch() {
    report("");
    mark(true);
  }
  function change(next: FlowDefinition) {
    touch();
    set(next);
  }
  function setTrigger(trigger: FlowTrigger) {
    change({ ...value, trigger });
  }
  function cancel() {
    if (!busy) {
      if (dirty) setLeave({ quit: false, proceed: close });
      else close();
    }
  }
  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    return registerLeaveGuard((next, proceed) => {
      if (!lock.current)
        setLeave({
          quit: next === "quit",
          proceed: () => {
            proceed();
            setLeave(undefined);
          },
        });
    });
  }, [dirty, busy]);
  function parse() {
    let draft: unknown = value;
    if (raw !== undefined) {
      try {
        draft = JSON.parse(raw);
      } catch {
        report(w.badJson);
        return;
      }
    } else if (value.trigger.kind === "schedule") {
      if (typeof cadence === "string") {
        report(cadence);
        return;
      }
      draft = { ...value, trigger: { ...value.trigger, cadence } };
    }
    const result = FlowDefinition.safeParse(draft);
    if (!result.success) {
      const issue = result.error.issues[0];
      const pos = issue?.path[0] === "steps" ? issue.path[1] : undefined;
      report(
        (typeof pos === "number" ? `${w.step(pos + 1)} · ` : "") +
          (issue?.code === "custom" && /[\u4e00-\u9fff]/.test(issue.message)
            ? issue.message
            : w.invalid),
      );
      return;
    }
    return {
      ...result.data,
      permission: limitPermission(result.data.permission, permissionCeiling),
    };
  }
  async function save() {
    if (lock.current) return;
    if (!dir) return report(w.trusted);
    const definition = parse();
    if (!definition) return;
    lock.current = true;
    saving(true);
    try {
      const result = await client.flows.save({
        projectDir: dir,
        flowId: flow?.flowId,
        revision: flow?.revision ?? 0,
        definition,
        enabled,
      });
      close();
      toast(w.saved);
      if (enabled && definition.trigger.kind === "hook") hook(result);
    } catch (e) {
      report(failure(e));
    } finally {
      lock.current = false;
      saving(false);
    }
  }
  const { trigger } = value;
  return (
    <Sheet label={title} className="auto-editor fl-sheet fl-editor" width={702} onClose={cancel}>
      <div className="fl-line" data-oc-dirty={dirty ? "" : undefined}>
        <h3>{title}</h3>
        <span className="sp" />
        {!flow && !dirty && (
          <Button
            size="sm"
            onClick={() => go({ page: "new", projectDir: dir || undefined, text: w.brief })}
          >
            <Icon name="spark" size="s" />
            {w.ai}
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => {
            if (raw === undefined) {
              const next =
                value.trigger.kind === "schedule" && typeof cadence !== "string"
                  ? { ...value, trigger: { ...value.trigger, cadence } }
                  : value;
              edit(JSON.stringify(next, null, 2));
            } else {
              const parsed = parse();
              if (!parsed) return;
              if (parsed.trigger.kind === "schedule") time(timeFields(parsed.trigger.cadence));
              set(parsed);
              edit(undefined);
              report("");
            }
          }}
        >
          {raw !== undefined ? w.form : w.raw}
        </Button>
        {flow && (
          <IconButton size="sm" icon="trash" label={w.remove} onClick={() => deleting(true)} />
        )}
      </div>
      <div className="fl-scroll" inert={busy}>
        {raw === undefined && (
          <input
            className="fld fl-title"
            placeholder={w.editTitle}
            aria-label={w.editTitle}
            value={value.title}
            onChange={(e) => change({ ...value, title: e.target.value })}
          />
        )}
        <div className="gp">
          <div className="sr">
            {w.dir}
            <div className="v">
              {flow ? (
                <span title={dir} className="el">
                  {folderName(dir)}
                </span>
              ) : (
                <Menu
                  label={w.dir}
                  value={dir}
                  items={folders.map((p) => ({
                    value: p.projectDir,
                    label: folderName(p.projectDir),
                  }))}
                  onChange={(v) => {
                    touch();
                    setDir(v);
                  }}
                />
              )}
              {raw === undefined && (
                <>
                  <Menu
                    label={w.agent}
                    value={value.agentId}
                    items={candidates.map((a) => ({
                      value: a.agentId,
                      label: agentName(a.agentId),
                    }))}
                    onChange={(agentId) => change({ ...value, agentId, permission: "ask" })}
                  />
                  <Menu
                    label={w.permission}
                    value={limitPermission(permission, permissionCeiling)}
                    items={options(permissions).filter(
                      (p) =>
                        (p.value !== "all" || !outside) &&
                        limitPermission(p.value, permissionCeiling) === p.value &&
                        (p.value !== "auto" ||
                          candidates.find((a) => a.agentId === value.agentId)?.capabilities
                            .autoReview),
                    )}
                    onChange={(permission) => change({ ...value, permission })}
                  />
                </>
              )}
              <Toggle
                label={w.enable}
                checked={enabled}
                onChange={(v) => {
                  touch();
                  toggle(v);
                }}
              />
            </div>
          </div>
          {raw === undefined && (
            <>
              <div className="sr">
                {w.trigger}
                <div className="v">
                  <Segmented
                    size="sm"
                    label={w.trigger}
                    value={trigger.kind}
                    options={options(triggers)}
                    onChange={(kind) => {
                      if (kind !== trigger.kind) setTrigger(triggerOf(kind));
                    }}
                  />
                </div>
              </div>
              {trigger.kind === "schedule" && (
                <>
                  <TimePicker
                    value={timing}
                    change={(patch) => {
                      touch();
                      time({ ...timing, ...patch });
                    }}
                    cadence={cadence}
                    now={now}
                    clock={clock}
                  />
                  <div className="sr">
                    {w.catchUp}
                    <span className="v">
                      <Toggle
                        label={w.catchUp}
                        checked={trigger.catchUp}
                        onChange={(catchUp) => setTrigger({ ...trigger, catchUp })}
                      />
                    </span>
                  </div>
                </>
              )}
              {trigger.kind === "hook" && <HookFields hook={trigger} change={setTrigger} />}
              {trigger.kind === "issue" && <Issues dir={dir} value={trigger} change={setTrigger} />}
              {trigger.kind === "pull" && (
                <>
                  <div className="sr">
                    <Repository
                      value={trigger.scope}
                      onChange={(scope) => setTrigger({ ...trigger, scope })}
                    />
                  </div>
                  <div className="sr">
                    <input
                      className="fld sm sp"
                      aria-label={w.tag}
                      placeholder={w.tag}
                      value={trigger.label ?? ""}
                      onChange={(e) =>
                        setTrigger({ ...trigger, label: e.target.value || undefined })
                      }
                    />
                  </div>
                </>
              )}
            </>
          )}
        </div>
        {!dir && <div className="fl-label k2">{w.trusted}</div>}
        {raw !== undefined ? (
          <textarea
            className="fld m fl-raw"
            spellCheck={false}
            aria-label={w.raw}
            value={raw}
            onChange={(e) => {
              touch();
              edit(e.target.value);
            }}
          />
        ) : (
          <>
            <StepList
              value={value}
              others={flows.filter((f) => f.projectDir === dir && flow?.flowId !== f.flowId)}
              onChange={change}
              initial={initial ?? (!flow ? value.steps[0]?.id : undefined)}
            />
            <details className="fl-advanced">
              <summary>{w.more}</summary>
              <div className="fl-inline">
                <Field label={w.tags}>
                  <input
                    className="fld sm"
                    defaultValue={value.tags.join("，")}
                    onChange={(e) => change({ ...value, tags: words(e.target.value) })}
                  />
                </Field>
                <Field label={w.concurrent}>
                  <input
                    className="fld sm"
                    min={1}
                    max={10}
                    type="number"
                    value={value.concurrency}
                    onChange={(e) => change({ ...value, concurrency: Number(e.target.value) })}
                  />
                </Field>
              </div>
            </details>
          </>
        )}
      </div>
      {error && (
        <div className="rd" role="alert">
          {error}
        </div>
      )}
      <div className="bs">
        <Button size="lg" disabled={busy} onClick={cancel}>
          {w.cancel}
        </Button>
        <Button kind="primary" size="lg" disabled={busy} onClick={() => void save()}>
          {busy ? <Spinner /> : null}
          {w.save}
        </Button>
      </div>
      {leave && (
        <Dialog
          title={w.leave}
          quit={leave.quit}
          confirm={w.discard}
          cancel={w.stay}
          danger
          busy={false}
          onClose={() => setLeave(undefined)}
          onConfirm={leave.proceed}
        />
      )}
      {remove && flow && (
        <Dialog
          title={w.danger}
          body={w.dangerHint}
          danger
          busy={busy}
          confirm={w.remove}
          onClose={() => deleting(false)}
          onConfirm={() => {
            if (lock.current) return;
            lock.current = true;
            saving(true);
            void client.flows
              .remove({ flowId: flow.flowId, revision: flow.revision })
              .then(close, (e) => {
                report(failure(e));
                deleting(false);
                saving(false);
                lock.current = false;
              });
          }}
        />
      )}
    </Sheet>
  );
}
