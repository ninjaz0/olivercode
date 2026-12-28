import type { Appearance, ManagedPolicy } from "@olivercode/contracts";
import { useState } from "react";
import { Button } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { r as renderText } from "../../../render/text.ts";
import { fontsFor, installedFonts } from "../../../theme/fonts.ts";
import { choice, group, item, row, Select, toggle } from "../Controls.tsx";
import { shared, words as w } from "../text.ts";
import type { Prefs } from "./common.tsx";
import { Picture, Styles, Themes } from "./Themes.tsx";
import { advancedWords, names, words as t } from "./text.ts";
import "./look.css";

type Area = "ui" | "chat" | "code" | "terminal";
const labels = { ui: t.ui, chat: t.chat, code: t.code, terminal: t.terminalFont };
const defaults = { ui: w.system, chat: t.same, code: t.fallback, terminal: t.sameCode };
function FontRow({ prefs, area }: { prefs: Prefs; area: Area }) {
  const { settings, save } = prefs;
  const [typed, type] = useState<string>();
  const query = typed?.trim() ?? "";
  const found = !!query && installedFonts(area === "terminal", [query]).includes(query);
  const a = settings.appearance;
  const font = a?.fonts?.[area];
  const value = font?.family ?? (area === "code" ? settings.codeFont : "");
  const options = installedFonts(area === "terminal", value ? [value] : []);
  const label = labels[area];
  const family = options.includes(value) ? value : "";
  function set(name: string, size: number | undefined) {
    const fonts = { ...a?.fonts };
    if (!name && !size) delete fonts[area];
    else fonts[area] = { ...(name && { family: name }), ...(size && { size }) };
    return save({ appearance: { ...a, fonts }, ...(area === "code" && { codeFont: name }) });
  }
  const vars = fontsFor(settings).vars;
  const size = font?.size;
  return (
    <div className="sr">
      <span className="look-font">
        {label}
        <small className="el" style={{ fontFamily: vars[`--${area}-family`], fontSize: size }}>
          {value && !family ? t.missing : t.test}
        </small>
      </span>
      <span className="v">
        <Select<string | null>
          label={label}
          value={family || defaults[area]}
          options={[
            { label: defaults[area], value: "" },
            ...options.map((value) => ({ value, label: value })),
            { label: t.findFont, value: null },
          ]}
          onChange={(name) => (name === null ? type("") : void set(name, size))}
        />
        {typed !== undefined && (
          <Sheet label={label} onClose={() => type(undefined)}>
            <h3>{label}</h3>
            <label className="fg">
              <span>{t.family}</span>
              <input
                className="fld"
                maxLength={100}
                value={typed}
                onChange={(e) => type(e.currentTarget.value)}
              />
            </label>
            <p
              role="status"
              style={found ? { fontFamily: `"${query}"`, fontSize: size } : undefined}
            >
              {!query || found ? t.test : area === "terminal" ? t.needMono : t.unknownFont}
            </p>
            <div className="bs">
              <Button onClick={() => type(undefined)}>{shared.cancel}</Button>
              <Button
                kind="primary"
                disabled={!found || prefs.saving}
                onClick={async () => {
                  if (found && (await set(query, size))) type(undefined);
                }}
              >
                {t.apply}
              </Button>
            </div>
          </Sheet>
        )}
        <Select
          label={label + t.fontSize}
          value={size ? String(size) : t.follow}
          options={[
            { label: t.follow, value: 0 },
            ...Array.from({ length: area === "ui" ? 6 : 10 }, (_, i) => ({
              value: 11 + i,
              label: String(11 + i),
            })),
          ]}
          onChange={(n) => set(family, n || undefined)}
        />
      </span>
    </div>
  );
}
export function lookGroups(prefs: Prefs, policy?: ManagedPolicy) {
  const { settings: s, save } = prefs;
  const help = `由组织设置 · ${policy?.support ?? "请联系组织管理员"}`;
  const a = s.appearance ?? {};
  const change = (values: Appearance) => void save({ appearance: { ...a, ...values } });
  const areas: Area[] = ["ui", "chat", "code", "terminal"];
  return [
    group(
      "",
      policy?.locked?.theme
        ? row(t.mode, w[s.theme], help)
        : item(
            t.mode,
            <div className="md">
              {(["light", "dark", "system"] as const).map((theme) => (
                <button
                  type="button"
                  key={theme}
                  aria-pressed={s.theme === theme}
                  onClick={() => {
                    if (theme !== s.theme) void save({ theme });
                  }}
                >
                  <div className="pv" data-sample={theme}>
                    <i />
                    <i />
                    <i />
                  </div>
                  {w[theme]}
                </button>
              ))}
            </div>,
            w.light,
            w.dark,
            w.system,
          ),
    ),
    group(
      w.theme,
      item(
        t.create,
        <Themes prefs={prefs} />,
        t.import,
        t.export,
        t.accepts,
        t.undo,
        t.add,
        ...Object.values(names),
      ),
      choice(
        t.contrast,
        a.contrast ?? "normal",
        [
          ["normal", w.normal],
          ["high", t.high],
        ],
        (contrast) => change({ contrast }),
      ),
      choice(
        t.glass,
        a.transparency ?? "normal",
        [
          ["normal", w.normal],
          ["less", t.less],
          ["off", w.off],
        ],
        (transparency) => change({ transparency }),
      ),
      choice(
        t.vision,
        a.vision ?? "normal",
        [
          ["normal", t.normal],
          ["protan", t.protan],
          ["deutan", t.deutan],
          ["tritan", t.tritan],
          ["mono", t.mono],
        ],
        (vision) => change({ vision }),
      ),
      item(t.picture, <Picture prefs={prefs} />, t.fade, t.fit, t.pick),
    ),
    group(
      w.text,
      policy?.locked?.textSize
        ? row(w.size, w[s.textSize], help)
        : choice(
            w.size,
            s.textSize,
            [
              ["small", w.small],
              ["normal", w.normal],
              ["large", w.large],
            ],
            (textSize) => void save({ textSize }),
          ),
      ...areas.map((area) =>
        item(
          labels[area],
          <FontRow prefs={prefs} area={area} />,
          t.fontSize,
          a.fonts?.[area]?.family ?? "",
        ),
      ),
      ...(a.fonts || s.codeFont
        ? [
            row(
              t.fontSize,
              <Button
                size="sm"
                onClick={() => void save({ appearance: { ...a, fonts: {} }, codeFont: "" })}
              >
                {t.reset}
              </Button>,
            ),
          ]
        : []),
      toggle(t.smooth, a.smoothing !== false, (smoothing) => change({ smoothing })),
      toggle(w.wrap, s.wrapCode, (wrapCode) => void save({ wrapCode })),
      toggle(
        renderText.mathSetting,
        s.mathRendering,
        (mathRendering) => void save({ mathRendering }),
      ),
    ),
    group(
      w.layout,
      choice(
        t.chatWidth,
        a.chatWidth ?? "normal",
        [
          ["narrow", t.narrow],
          ["normal", w.normal],
          ["wide", t.wide],
        ],
        (chatWidth) => change({ chatWidth }),
      ),
      choice(
        t.previewWidth,
        a.previewWidth ?? "normal",
        [
          ["normal", w.normal],
          ["wide", t.wide],
        ],
        (previewWidth) => change({ previewWidth }),
      ),
      toggle(t.sharedWidth, a.sharedWidth !== false, (sharedWidth) => change({ sharedWidth })),
      row(t.details, <Details prefs={prefs} />, "", t.steps, t.changes, t.terminal),
      choice(
        t.effort,
        a.effort ?? "text",
        [
          ["text", t.text],
          ["icon", t.icon],
        ],
        (effort) => change({ effort }),
      ),
      policy?.locked?.motion
        ? row(w.animation, w[s.motion], help)
        : choice(
            w.animation,
            s.motion,
            [
              ["off", w.off],
              ["fast", w.fast],
              ["normal", w.normal],
            ],
            (motion) => void save({ motion }),
          ),
      choice(
        w.time,
        s.clock,
        [
          ["local", w.localTime],
          ["24", w.hour24],
          ["12", w.hour12],
        ],
        (clock) => void save({ clock }),
      ),
      choice(
        w.quota,
        s.quotaDisplay,
        [
          ["left", w.left],
          ["used", w.used],
        ],
        (quotaDisplay) => void save({ quotaDisplay }),
      ),
    ),
    group(
      t.advanced,
      policy?.disabled?.includes("layoutScripts")
        ? row(t.css, w.off, help)
        : item(
            t.css,
            <Styles prefs={prefs} />,
            t.cssOn,
            t.edit,
            advancedWords.mode,
            advancedWords.title,
          ),
    ),
  ];
}
function Details({ prefs }: { prefs: Prefs }) {
  const {
    settings: { appearance: a },
    save,
  } = prefs;
  const keys = ["steps", "changes", "terminal"] as const;
  const current = a?.details ?? [...keys];
  return (
    <span className="f look-inline">
      {keys.map((key) => {
        const selected = current.includes(key);
        return (
          <Button
            key={key}
            kind={selected ? "primary" : "outline"}
            size="sm"
            aria-pressed={selected}
            disabled={selected && current.length === 1}
            onClick={() =>
              void save({
                appearance: {
                  ...a,
                  details: selected ? current.filter((v) => v !== key) : [...current, key],
                },
              })
            }
          >
            {t[key]}
          </Button>
        );
      })}
    </span>
  );
}
