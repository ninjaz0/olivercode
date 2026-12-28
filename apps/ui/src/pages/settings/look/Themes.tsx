import { importTheme, type Mode, preset, presets } from "@olivercode/appearance";
import type { Appearance, AppSettings, ThemeFile } from "@olivercode/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useRoute } from "../../../app/route.ts";
import { Button, Segmented } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { readText, storeAsset } from "../../../theme/assets.ts";
import { picture } from "../../../theme/picture.ts";
import { useAppearance } from "../../../theme/Theme.tsx";
import { choice, row, toggle } from "../Controls.tsx";
import { AdvancedEditor } from "./Advanced.tsx";
import { PickFile, type Prefs, Slider } from "./common.tsx";
import { CssEditor, type Draft, ThemeEditor } from "./Editor.tsx";
import { advancedWords as advanced, names, words as t } from "./text.ts";

export function Themes({ prefs }: { prefs: Prefs }) {
  const client = useClient();
  const toast = useToast();
  const { mode, assets } = useAppearance();
  const { settings, save } = prefs;
  const a = settings.appearance ?? {};
  const [target, select] = useState<Mode>();
  const shown = target ?? mode;
  const chosen = a[shown] ?? "default";
  const known = presets.find((p) => p.id === chosen);
  const active = assets.themes.get(chosen) ?? preset(chosen, shown);
  const title = known ? names[known.id] : active.name;
  const [draft, edit] = useState<Draft>();
  const [review, setReview] = useState<string>();
  const extra =
    settings.cssEnabled && a.styleMode === "advanced" && a.advancedCss === assets.advanced?.id
      ? assets.advanced?.source
      : undefined;
  const route = useRoute();
  const openEditor = useEffectEvent(() => edit({ theme: { ...active, name: t.myTheme } }));
  useEffect(() => {
    if (route.page === "settings" && route.section === "look/edit") openEditor();
  }, [route]);
  const [busy, setBusy] = useState(false);
  const stored = a.library ?? [];
  const previous = { mode: settings.theme, light: a.light ?? "default", dark: a.dark ?? "default" };
  function choose(id: string, m: Mode, library = stored) {
    const theme: AppSettings["theme"] =
      settings.theme === "system" || mode === m ? settings.theme : m;
    return save({ theme, appearance: { ...a, library, [m]: id, previous } });
  }
  async function add(theme: ThemeFile) {
    if (stored.length >= 64) {
      toast(t.full);
      return false;
    }
    const taken = new Set([
      ...Object.values(names),
      ...[...assets.themes.values()].map((x) => x.name),
    ]);
    let name = theme.name.trim();
    for (let n = 2; taken.has(name); n++) name = theme.name.trim().slice(0, 40) + t.number(n);
    const saved = await storeAsset(client, { kind: "theme", value: { ...theme, name } }, (id) =>
      choose(id, theme.mode, [...stored, id]),
    );
    if (saved) {
      select(undefined);
      if (draft?.advancedCss) setReview(draft.advancedCss);
    }
    return saved;
  }
  async function exportTheme() {
    setBusy(true);
    try {
      if (
        (
          await client.shell.exportPreferences({
            ...active,
            name: title,
            ...(extra && { advancedCss: extra }),
          })
        ).saved
      )
        toast(t.loaded);
    } catch {
      toast(t.exportError);
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    const { previous: old, ...rest } = a;
    const next: Appearance = { ...rest, library: stored.filter((v) => v !== id) };
    if (old && old.dark !== id && old.light !== id) next.previous = old;
    if (next.light === id) delete next.light;
    if (next.dark === id) delete next.dark;
    if (await save({ appearance: next }))
      await client.appearance.release({ id }).catch(() => toast(t.error));
  }
  function back() {
    if (!a.previous) return;
    const { mode: theme, ...ids } = a.previous;
    select(undefined);
    void save({ theme, appearance: { ...a, ...ids, previous } });
  }
  return (
    <>
      <div className="f look-swatches">
        <div className="ths">
          {presets.map((p) => (
            <button
              type="button"
              aria-pressed={chosen === p.id}
              key={p.id}
              onClick={() => {
                if (chosen !== p.id) void choose(p.id, shown);
              }}
            >
              <i
                style={{
                  background: `linear-gradient(135deg,${p[shown][1]} 50%,${p[shown][0]} 50%)`,
                }}
              />
              {names[p.id]}
            </button>
          ))}
        </div>
        <Segmented
          label={t.setFor}
          size="sm"
          options={[
            { label: t.day, value: "light" },
            { label: t.night, value: "dark" },
          ]}
          value={shown}
          onChange={select}
        />
      </div>
      {stored.map((id) => {
        const theme = assets.themes.get(id);
        if (theme && theme.mode !== shown) return null;
        return (
          <div className="sr" key={id}>
            <span className="el" title={theme?.name}>
              {theme?.name ?? t.broken}
            </span>
            <span className="v">
              {theme &&
                (chosen === id ? (
                  <span className="bl">{t.used}</span>
                ) : (
                  <Button size="sm" onClick={() => void choose(id, shown)}>
                    {t.apply}
                  </Button>
                ))}
              <Button size="sm" onClick={() => void remove(id)}>
                {t.deleteTheme}
              </Button>
            </span>
          </div>
        );
      })}
      {a.previous &&
        row(
          t.current,
          <>
            <span className="el">{title}</span>
            <Button size="sm" onClick={back}>
              {t.undo}
            </Button>
          </>,
        ).content}
      {
        row(
          t.create,
          <Button
            size="sm"
            title={t.duplicate}
            onClick={() => edit({ theme: { ...active, name: t.myTheme } })}
          >
            {t.add}
          </Button>,
        ).content
      }
      {
        row(
          t.import,
          <>
            <Button size="sm" disabled={busy} onClick={() => void exportTheme()}>
              {t.export}
            </Button>
            <PickFile
              accept=".json,.jsonc"
              error={t.badFile}
              onPick={async (file) => edit(importTheme(await readText(file)))}
            />
          </>,
          extra ? advanced.export : t.accepts,
        ).content
      }
      {review && (
        <AdvancedEditor imported={review} prefs={prefs} close={() => setReview(undefined)} />
      )}
      {draft && <ThemeEditor draft={draft} close={() => edit(undefined)} save={add} />}
    </>
  );
}
export function Picture({ prefs }: { prefs: Prefs }) {
  const {
    settings: { appearance: a },
    save,
  } = prefs;
  const client = useClient();
  const { assets, colors } = useAppearance();
  const toast = useToast();
  const change = (values: Appearance) => save({ appearance: { ...a, ...values } });
  async function remove() {
    const { picture: id, ...rest } = a ?? {};
    if (id && (await save({ appearance: rest })))
      await client.appearance.release({ id }).catch(() => toast(t.error));
  }
  return (
    <>
      {
        row(
          t.picture,
          <>
            {assets.picture && <img className="look-thumbnail" alt="" src={assets.picture.data} />}
            {a?.picture && (
              <Button size="sm" onClick={() => void remove()}>
                {t.remove}
              </Button>
            )}
            <PickFile
              label={a?.picture ? t.replace : t.pick}
              accept="image/png,image/jpeg,image/webp"
              error={t.imageError}
              onPick={async (file) => {
                const value = await picture(file);
                await storeAsset(
                  client,
                  { kind: "picture", value },
                  (picture) => change({ picture }),
                  a?.picture,
                );
              }}
            />
          </>,
          a?.picture
            ? assets.missing.includes(a.picture)
              ? t.broken
              : colors.high || a.transparency === "off"
                ? t.hidden
                : ""
            : "",
        ).content
      }
      {a?.picture && (
        <>
          {
            choice(
              t.fit,
              a.fit ?? "cover",
              [
                ["cover", t.cover],
                ["contain", t.contain],
              ],
              (fit) => void change({ fit }),
            ).content
          }
          {
            row(
              t.fade,
              <Slider
                label={t.fade}
                value={a.opacity ?? 60}
                save={(opacity) => void change({ opacity })}
              />,
            ).content
          }
        </>
      )}
    </>
  );
}
export function Styles({ prefs }: { prefs: Prefs }) {
  const {
    settings: { appearance: a, cssEnabled },
    save,
  } = prefs;
  const [open, set] = useState<"basic" | "advanced">();
  const { assets, colors } = useAppearance();
  const client = useClient();
  const toast = useToast();
  const active = cssEnabled && a?.styleMode === "advanced";
  async function remove(key: "css" | "advancedCss") {
    const next = { ...a };
    const id = next[key];
    delete next[key];
    const selected = (key === "advancedCss") === (a?.styleMode === "advanced");
    if (selected) delete next.styleMode;
    if (id && (await save({ appearance: next, ...(selected && { cssEnabled: false }) })))
      await client.appearance.release({ id }).catch(() => toast(t.error));
  }
  return (
    <>
      {
        row(
          t.css,
          <>
            {a?.css && (
              <Button size="sm" onClick={() => void remove("css")}>
                {t.remove}
              </Button>
            )}
            <Button size="sm" onClick={() => set("basic")}>
              {t.edit}
            </Button>
          </>,
          a?.css && assets.missing.includes(a.css) ? t.broken : "",
        ).content
      }
      {a?.css &&
        assets.css &&
        toggle(
          t.cssOn,
          !!cssEnabled && !active,
          (cssEnabled) => void save({ cssEnabled, appearance: { ...a, styleMode: "basic" } }),
        ).content}
      {
        toggle(
          advanced.mode,
          !!active,
          (enabled) => {
            if (enabled) set("advanced");
            else void save({ cssEnabled: false });
          },
          active && colors.high ? advanced.high : advanced.intro,
        ).content
      }
      {a?.advancedCss &&
        row(
          advanced.title,
          <>
            <Button size="sm" onClick={() => void remove("advancedCss")}>
              {t.remove}
            </Button>
            <Button size="sm" onClick={() => set("advanced")}>
              {advanced.edit}
            </Button>
          </>,
          assets.missing.includes(a.advancedCss)
            ? t.broken
            : active
              ? advanced.active
              : advanced.off,
        ).content}
      {open === "basic" && <CssEditor prefs={prefs} close={() => set(undefined)} />}
      {open === "advanced" && <AdvancedEditor prefs={prefs} close={() => set(undefined)} />}
    </>
  );
}
