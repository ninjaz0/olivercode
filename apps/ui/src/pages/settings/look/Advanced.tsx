import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useClient } from "../../../app/client.tsx";
import { Button } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { advancedSheet, installSheet } from "../../../theme/advanced.ts";
import { storeAsset } from "../../../theme/assets.ts";
import { useAppearance } from "../../../theme/Theme.tsx";
import { shared } from "../text.ts";
import type { Prefs } from "./common.tsx";
import { advancedWords as t, words as w } from "./text.ts";

// Keep the sample in a separate tree. No selector supplied by the author is
// ever installed in the settings document while the user is deciding.
function Preview({ sheet }: { sheet?: CSSStyleSheet }) {
  const ref = useRef<HTMLElement>(null);
  const [root, set] = useState<ShadowRoot>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) set(el.shadowRoot ?? el.attachShadow({ mode: "open" }));
  }, []);
  useLayoutEffect(() => {
    if (root && sheet) return installSheet(root, sheet);
  }, [root, sheet]);
  return (
    <section className="look-sample" ref={ref} aria-label={t.preview}>
      {root &&
        createPortal(
          <div className="win" data-page="task">
            <aside className="oc-side">
              <div
                className="row"
                data-task="sample"
                style={{ padding: "5px 8px", background: "var(--bluebg)" }}
              >
                <span className="el" title={w.example}>
                  {w.example}
                </span>
              </div>
            </aside>
            <main className="oc-task">
              <div className="oc-scroll">
                <div className="me" style={{ display: "flex", justifyContent: "end" }}>
                  <div style={{ padding: "6px", background: "var(--bg2)" }}>{w.message}</div>
                </div>
                <div className="oc-answer">
                  <div className="oc-say">
                    <p>{w.reply}</p>
                  </div>
                </div>
              </div>
              <div className="oc-composer">
                <textarea aria-label={w.chat} rows={1} readOnly value={w.message} />
              </div>
            </main>
            <aside className="oc-overview">
              <div className="oc-diff">
                <div className="cl">
                  <code className="oc-code">const title = {w.sampleCode}</code>
                </div>
              </div>
            </aside>
          </div>,
          root,
        )}
    </section>
  );
}

export function AdvancedEditor({
  prefs,
  close,
  imported,
}: {
  prefs: Prefs;
  close: () => void;
  imported?: string;
}) {
  const client = useClient(),
    toast = useToast();
  const { assets, colors } = useAppearance();
  const { settings, save } = prefs;
  const a = settings.appearance;
  const [source, set] = useState(imported ?? assets.advanced?.source ?? t.example);
  const [deadline, trial] = useState(0);
  const [remaining, count] = useState(0);
  const [busy, wait] = useState(false);
  const sheet = useMemo(() => {
    try {
      return advancedSheet(source);
    } catch {
      return undefined;
    }
  }, [source]);
  useLayoutEffect(() => {
    if (!deadline) return;
    const tick = () => count(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 125);
    const stop = window.setTimeout(() => count(0), Math.max(0, deadline - Date.now()));
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [deadline]);
  async function keep() {
    if (!sheet || busy || Date.now() >= deadline || !remaining) return;
    wait(true);
    try {
      if (
        await storeAsset(
          client,
          { kind: "advanced", value: source },
          (advancedCss) =>
            save({ cssEnabled: true, appearance: { ...a, advancedCss, styleMode: "advanced" } }),
          a?.advancedCss,
        )
      )
        close();
    } catch {
      toast(w.error);
    } finally {
      wait(false);
    }
  }
  const title = imported ? t.import : t.title;
  return (
    <Sheet
      label={title}
      width={630}
      className="look-editor"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{title}</h3>
      <p>{imported ? t.review : t.intro}</p>
      <p>{w.rescue}</p>
      <details className="look-report">
        <summary>{w.reference}</summary>
        <p>{t.syntax}</p>
      </details>
      <textarea
        className="fld m"
        rows={5}
        aria-label={t.title}
        maxLength={16384}
        spellCheck={false}
        value={source}
        readOnly={!!remaining || busy}
        aria-invalid={!sheet}
        onChange={(event) => {
          trial(0);
          set(event.currentTarget.value);
        }}
      />
      {!sheet && (
        <div className="rd" role="alert">
          {t.invalid}
        </div>
      )}
      <Preview sheet={remaining ? sheet : undefined} />
      <p role="status">
        {remaining ? t.trial(remaining) : deadline ? t.expired : colors.high ? t.high : ""}
      </p>
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {remaining ? t.back : shared.cancel}
        </Button>
        {remaining ? (
          <Button kind="primary" disabled={busy} onClick={() => void keep()}>
            {t.keep}
          </Button>
        ) : (
          <Button
            kind="primary"
            disabled={!sheet || busy}
            onClick={() => trial(Date.now() + 10000)}
          >
            {t.try}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
