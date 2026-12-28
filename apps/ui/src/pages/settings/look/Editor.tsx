import {
  buttonInk,
  type importTheme,
  palette,
  parseCss,
  ratio,
  readable,
  repair,
} from "@olivercode/appearance";
import { ThemeFile } from "@olivercode/contracts";
import { type CSSProperties, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { storeAsset } from "../../../theme/assets.ts";
import { useAppearance } from "../../../theme/Theme.tsx";
import { shared, words as w } from "../text.ts";
import type { Prefs } from "./common.tsx";
import { advancedWords as advanced, words as t } from "./text.ts";

export type Draft = {
  theme: ThemeFile;
  report?: ReturnType<typeof importTheme>["report"];
  advancedCss?: string;
};
export function Sample({ style, css = false }: { style: CSSProperties; css?: boolean }) {
  return (
    <div className="look-sample" style={style}>
      <div className="me">
        <div>{t.message}</div>
      </div>
      <div className="say">
        {t.reply} {css && <span className="chip">{t.example}</span>}
      </div>
      {css ? (
        <div className="row on">
          <span className="av">A</span>
          {t.example}
        </div>
      ) : (
        <>
          <div className="m look-code">
            <span className="kw">const</span> <span className="fn">title</span> ={" "}
            <span className="str">{t.sampleCode}</span>
          </div>
          <div className="f look-pair">
            <span className="gr">{t.added}</span>
            <span className="rd">{t.deleted}</span>
          </div>
          <div className="f look-pair">
            <span className="m look-console">PS &gt; {t.terminal}</span>
            <span className="sp" />
            <span className="btn r sm">{t.delete}</span>
            <span className="btn p sm">{t.allow}</span>
          </div>
        </>
      )}
    </div>
  );
}
export function ThemeEditor({
  draft,
  save,
  close,
}: {
  draft: Draft;
  save: (theme: ThemeFile) => Promise<boolean>;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const [theme, set] = useState(draft.theme);
  const [busy, wait] = useState(false);
  const fixed = repair(theme, colors.high);
  const weak =
    theme.background !== fixed.background ||
    theme.foreground !== fixed.foreground ||
    theme.accent !== fixed.accent ||
    theme.sidebar !== fixed.sidebar;
  const ok = ThemeFile.safeParse(theme).success;
  const sample = palette(theme, { contrast: colors.high ? "high" : "normal" });
  const title = draft.report ? t.report : t.create;
  const toast = useToast();
  async function apply() {
    if (!ok || busy || weak) return;
    wait(true);
    try {
      if (await save(theme)) close();
    } catch {
      toast(t.error);
    } finally {
      wait(false);
    }
  }
  return (
    <Sheet
      label={title}
      width={620}
      onClose={() => {
        if (!busy) close();
      }}
      className="look-editor"
    >
      <h3>{title}</h3>
      <label className="fg">
        <span>
          {t.name} · {w[theme.mode]}
        </span>
        <input
          className="fld"
          maxLength={48}
          value={theme.name}
          onChange={(e) => set({ ...theme, name: e.currentTarget.value })}
        />
      </label>
      {!ok && (
        <p role="alert" className="rd">
          {t.checkName}
        </p>
      )}
      <div className="look-grid">
        <div>
          {(["background", "foreground", "accent"] as const).map((k) => (
            <label className="f look-color" key={k}>
              <span>{t[k]}</span>
              <span className="sp" />
              <span className="m k2">{theme[k]}</span>
              <input
                type="color"
                aria-label={t[k]}
                value={theme[k]}
                onChange={(e) => set({ ...theme, [k]: e.currentTarget.value })}
              />
            </label>
          ))}
          <div className="t12 n k2">
            {t.ratio(
              ratio(theme.background, theme.foreground).toFixed(2),
              ratio(theme.accent, buttonInk).toFixed(2),
            )}
          </div>
        </div>
        <Sample style={sample.vars as CSSProperties} />
      </div>
      {weak && (
        <div className="f look-warning" role="alert">
          {t.weak}
          <span className="sp" />
          <Button size="sm" onClick={() => set(fixed)}>
            {t.fix}
          </Button>
        </div>
      )}
      {draft.advancedCss && <p className="am">{advanced.included}</p>}
      {draft.report && (
        <div className="look-report">
          {(["used", "inferred", "ignored"] as const).map((key, i) => {
            const list = draft.report?.[key] ?? [];
            return (
              <details key={key} open={key === "ignored"}>
                <summary>
                  {[t.mapped, t.guessed, t.ignored][i]} {list.length}
                </summary>
                <div className="m t12">{list.join(" · ") || t.none}</div>
              </details>
            );
          })}
        </div>
      )}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {shared.cancel}
        </Button>
        <Button kind="primary" disabled={busy || weak || !ok} onClick={() => void apply()}>
          {busy && <Spinner />}
          {t.apply}
        </Button>
      </div>
    </Sheet>
  );
}
export function CssEditor({ prefs, close }: { prefs: Prefs; close: () => void }) {
  const { assets, colors } = useAppearance();
  const client = useClient();
  const {
    settings: { appearance: a },
    save,
  } = prefs;
  const [source, set] = useState(assets.css?.source ?? t.sample);
  const [busy, wait] = useState(false);
  const toast = useToast();
  let vars: Record<string, string> | undefined;
  try {
    vars = parseCss(source);
  } catch {
    /* The editor stays accessible with an invalid draft. */
  }
  if (vars)
    for (const [key, value] of Object.entries(vars)) {
      if (key.endsWith("background-color"))
        vars[key] = readable(value, colors.ink, colors.high ? 7 : 4.5);
    }
  async function apply() {
    if (!vars || busy || !source.trim()) return;
    wait(true);
    try {
      if (
        await storeAsset(
          client,
          { kind: "css", value: source },
          (css) => save({ appearance: { ...a, css, styleMode: "basic" }, cssEnabled: true }),
          a?.css,
        )
      )
        close();
    } catch {
      toast(t.error);
    } finally {
      wait(false);
    }
  }
  return (
    <Sheet
      label={t.css}
      width={580}
      onClose={() => {
        if (!busy) close();
      }}
      className="look-editor"
    >
      <h3>{t.css}</h3>
      <p>{t.guide}</p>
      <details className="look-report">
        <summary>{t.reference}</summary>
        <p>{t.syntax}</p>
      </details>
      <textarea
        className="fld m"
        aria-label={t.css}
        aria-invalid={!vars}
        spellCheck={false}
        rows={5}
        maxLength={8192}
        value={source}
        onChange={(e) => set(e.currentTarget.value)}
      />
      {!vars && (
        <div role="alert" className="rd">
          {t.invalid}
        </div>
      )}
      <Sample css style={(vars ?? {}) as CSSProperties} />
      <p className="t12">{t.rescue}</p>
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {shared.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={!vars || !source.trim() || busy}
          onClick={() => void apply()}
        >
          {busy && <Spinner />}
          {t.use}
        </Button>
      </div>
    </Sheet>
  );
}
