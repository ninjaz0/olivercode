import {
  type AppSettings,
  credential,
  type GitPreferences,
  projectKey,
} from "@olivercode/contracts";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { Button, Segmented, Toggle } from "../../kit/basic.tsx";
import { sameModel, useServices } from "../../writing/models.ts";
import { w as writing } from "../../writing/text.ts";
import { methods } from "../pr/text.ts";
import { modelOptions } from "../settings/TextLimits.tsx";
import { useConnection } from "./Connection.tsx";
import { clean, Pending, useAction, useRead, version, Window } from "./shared.tsx";
import { validStem } from "./start.ts";
import { gitText as t } from "./text.ts";

export function useAutoUpdates() {
  const { git } = useClient();
  const { settings } = useSettings();
  const enabled = JSON.stringify(
    Object.entries(settings.projectSettings ?? {})
      .filter(([, s]) => s.git?.autoKey)
      .map(([dir]) => dir),
  );
  useEffect(() => {
    if (enabled === "[]") return;
    const projects: string[] = JSON.parse(enabled);
    let active = true,
      running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        for (const workDir of projects) {
          if (!active) break;
          await git
            .autoUpdate({ workDir, background: document.hidden || !document.hasFocus() })
            .catch(() => {});
        }
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [git, enabled]);
}
type Props = { settings: AppSettings; dir?: string; save: (v?: GitPreferences) => void };
export function GitOptions(props: Props) {
  const [open, set] = useState(false);
  return (
    <div className="sr">
      <span>{t.preferences}</span>
      <span className="v">
        <Button size="sm" onClick={() => set(true)}>
          {t.configure}
        </Button>
      </span>
      {open && <Editor {...props} close={() => set(false)} />}
    </div>
  );
}

function Editor({ settings, dir, save, close }: Props & { close: () => void }) {
  const { git } = useClient();
  const agents = useApp((s) => s.agents);
  const own = dir
    ? settings.projectSettings?.[projectKey(settings.projectSettings, dir)]?.git
    : settings.git;
  const [patch, set] = useState<GitPreferences>(own ?? {});
  const p = { ...settings.git, ...patch };
  const [page, selectPage] = useState<"branches" | "writing" | "updates">("branches");
  const action = useAction();
  const needRemote = page === "updates" || !!patch.autoKey;
  const plan = useRead(
    useCallback(
      async () => (dir && needRemote ? git.refreshPlan({ workDir: dir }) : null),
      [dir, git, needRemote],
    ),
  );
  const offer = plan.data;
  const login = useConnection(offer?.url ?? "", action.busy);
  const options = modelOptions(
    [...agents.values()].map((a) => a.status),
    useServices().result ?? [],
  );
  const invalid = !!p.prefix && !validStem(`${p.prefix}task`);
  const sensitive = credential.test([p.prefix, p.branchAdvice, p.writing].join("\n"));
  function change(key: keyof GitPreferences, value: unknown) {
    const next = { ...patch, [key]: value };
    if (value === undefined) delete next[key];
    set(next);
  }
  function row(key: keyof GitPreferences, label: string, control: ReactNode) {
    return (
      <div className="sr" key={key}>
        <span className="sp">{label}</span>
        {control}
        {dir && patch[key] !== undefined && key !== "autoKey" && (
          <Button size="sm" aria-label={label + t.reset} onClick={() => change(key, undefined)}>
            {t.reset}
          </Button>
        )}
      </div>
    );
  }
  const toggle = (key: keyof GitPreferences, label: string, defaultValue = false) =>
    row(
      key,
      label,
      <Toggle
        label={label}
        checked={!!(p[key] ?? defaultValue)}
        onChange={(v) => change(key, v)}
      />,
    );
  const pick = (
    key: keyof GitPreferences,
    label: string,
    options: Record<string, string>,
    fallback: string,
  ) =>
    row(
      key,
      label,
      <select
        className="fld sm"
        aria-label={label}
        value={String(p[key] ?? fallback)}
        onChange={(e) => change(key, e.target.value)}
      >
        {Object.entries(options).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>,
    );
  const interval = (key: "interval" | "backgroundInterval", label: string, base: number) =>
    row(
      key,
      label,
      <select
        className="fld sm"
        aria-label={label}
        value={p[key] ?? base}
        onChange={(e) => change(key, Number(e.target.value))}
      >
        {[1, 5, 10, 15, 30, 60, 120, 360, 1440].map((n) => (
          <option key={n} value={n}>
            {t.minutes(n)}
          </option>
        ))}
      </select>,
    );
  const enabling = !!patch.autoKey && patch.autoKey !== own?.autoKey;
  const apply = () =>
    void action.run(async (actionId) => {
      if (enabling && dir) {
        if (!offer?.autoKey || offer.autoKey !== patch.autoKey) {
          selectPage("updates");
          plan.retry();
          return;
        }
        const access = await login.ask(actionId);
        if (access === null) return;
        await git.refresh({ workDir: dir, actionId, ...version(offer), access });
      }
      save(Object.keys(patch).length || !dir ? patch : undefined);
      close();
    });
  return (
    <Window
      title={t.preferences}
      close={close}
      width={540}
      busy={action.busy}
      stop={action.stop}
      error={invalid ? t.nameInvalid : sensitive ? t.sensitive : action.error}
      confirm={action.error ? t.reload : enabling ? t.enableAndSave : t.save}
      disabled={invalid || sensitive || login.blocked}
      onConfirm={
        action.error
          ? () => {
              login.reset();
              plan.retry();
              action.setError(undefined);
            }
          : apply
      }
    >
      <div className="f oc-git-tabs">
        <Segmented
          size="sm"
          label={t.preferences}
          value={page}
          options={(["branches", "writing", "updates"] as const).map((value) => ({
            value,
            label: t[value],
          }))}
          onChange={(next) => {
            if (!action.busy) selectPage(next);
          }}
        />
        <span className="sp" />
        <span className="el k2 t12" title={dir}>
          {dir ? clean(dir) : t.global}
        </span>
      </div>
      <fieldset className="gp oc-git-options" disabled={action.busy}>
        {page === "branches" && (
          <>
            {toggle("remoteStart", t.remoteStart)}
            {pick("naming", t.naming, t.namingModes, "random")}
            {row(
              "prefix",
              t.prefix,
              <input
                className="fld sm m"
                aria-label={t.prefix}
                value={p.prefix ?? ""}
                maxLength={64}
                placeholder="olivercode/"
                onChange={(e) => change("prefix", e.target.value)}
              />,
            )}
            {p.naming === "model" &&
              row(
                "branchAdvice",
                t.branchAdvice,
                <textarea
                  className="fld sm"
                  aria-label={t.branchAdvice}
                  value={p.branchAdvice ?? ""}
                  rows={3}
                  maxLength={800}
                  onChange={(e) => change("branchAdvice", e.target.value)}
                />,
              )}
            {pick("mergeMethod", t.mergeMethod, methods, "squash")}
            {toggle("removeCredits", t.removeCredits)}
            {!dir && toggle("organized", t.organized)}
          </>
        )}
        {page === "writing" && (
          <>
            {pick("style", t.style, t.styles, "simple")}
            {row(
              "writing",
              t.writingAdvice,
              <textarea
                className="fld sm"
                aria-label={t.writingAdvice}
                rows={4}
                value={p.writing ?? ""}
                maxLength={2000}
                onChange={(e) => change("writing", e.target.value)}
              />,
            )}
            {toggle("useTemplate", t.useTemplate, true)}
            {row(
              "writer",
              t.writer,
              <select
                className="fld sm"
                aria-label={t.writer}
                value={JSON.stringify(p.writer) ?? ""}
                onChange={(e) =>
                  change("writer", e.target.value ? JSON.parse(e.target.value) : undefined)
                }
              >
                <option value="">{t.inheritModel}</option>
                {p.writer && !options.some((o) => p.writer && sameModel(o.value, p.writer)) && (
                  <option disabled value={JSON.stringify(p.writer)}>
                    {writing.inactive}
                  </option>
                )}
                {options.map((o) => (
                  <option key={o.label} value={JSON.stringify(o.value)}>
                    {o.label}
                  </option>
                ))}
              </select>,
            )}
          </>
        )}
        {page === "updates" && (
          <>
            {dir &&
              row(
                "autoKey",
                t.autoUpdate,
                !patch.autoKey && !offer?.autoKey ? (
                  <span className="k2 t12">{offer ? "当前不可用" : "未开启"}</span>
                ) : (
                  <Toggle
                    label={t.autoUpdate}
                    checked={!!patch.autoKey}
                    onChange={(v) => change("autoKey", v ? offer?.autoKey : undefined)}
                  />
                ),
              )}
            {interval("interval", t.interval, 5)}
            {interval("backgroundInterval", t.backgroundInterval, 30)}
          </>
        )}
      </fieldset>
      {((page === "writing" && p.writer && p.writer.mode !== "off") ||
        (page === "branches" && p.naming === "model")) && <p className="t12">{t.aiCost}</p>}
      {page === "updates" &&
        dir &&
        (offer ? (
          offer.autoKey ? (
            <>
              <div className="path m">
                {clean(offer.url)} · {clean(offer.branch)}
              </div>
              {patch.autoKey && (
                <p className="t12">
                  {patch.autoKey === offer.autoKey ? t.autoNotice : t.autoReset}
                </p>
              )}
            </>
          ) : (
            <p>{t.autoUnavailable}</p>
          )
        ) : (
          <Pending {...plan} />
        ))}
      {login.prompt}
    </Window>
  );
}
