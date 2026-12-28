import { jsonData } from "@olivercode/appearance";
import { type KeyMap, ShortcutFile } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Key } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import {
  assign,
  changes,
  chordOf,
  conflicts,
  defaults,
  display,
  legal,
  problem,
  sendLayout,
} from "../../../shortcuts/bindings.ts";
import { commonOwners } from "../../../shortcuts/owners.ts";
import { type Command, shortcuts } from "../../../shortcuts/table.ts";
import { keyText as t } from "../../../shortcuts/text.ts";
import { useKeys } from "../../../shortcuts/useKeys.ts";
import { readText } from "../../../theme/assets.ts";
import { choice, group, row } from "../Controls.tsx";
import { PickFile, type Prefs } from "../look/common.tsx";
import type { Ask } from "../Preferences.tsx";
import { words as w } from "../text.ts";
import "./style.css";

type Bindings = ReturnType<typeof useKeys>;
type Save = (map: KeyMap) => Promise<boolean>;

function Chord({ value }: { value?: string | null }) {
  const parts = display(value);
  return (
    <span className="oc-chord">
      {parts.length ? parts.map((key) => <Key key={key}>{key}</Key>) : t.empty}
    </span>
  );
}
function Recording({
  entry,
  close,
  restore,
  save,
  busy,
}: {
  entry: Command;
  close: () => void;
  restore: boolean;
  save: Save;
  busy: boolean;
}) {
  const { map, mac, base } = useKeys();
  const id = entry.id;
  const [value, record] = useState(restore ? (base[id] ?? null) : (map[id] ?? null));
  useEffect(() => {
    const capture = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.key === "Escape") return;
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === "Tab" ||
          (event.target instanceof HTMLButtonElement && ["Enter", " "].includes(event.key)))
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const key = chordOf(event);
      if (key && !busy) record(key);
    };
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [busy]);
  const warning = commonOwners(value, mac);
  const issue = value ? problem(id, value, mac) : undefined;
  const taken = conflicts(map, entry, value);
  const swapped = taken.length === 1 && map[id] ? assign(map, entry, value, mac, true) : undefined;
  async function commit(next?: KeyMap) {
    if (next && (await save(next))) close();
  }
  const apply = issue ? undefined : assign(map, entry, value, mac);
  return (
    <Sheet
      label={t.record(entry.label)}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{entry.label}</h3>
      <p>{t.editing}</p>
      <div className="oc-record" aria-live="polite">
        <Chord value={value} />
      </div>
      <p>
        {t.defaultKey}　<Chord value={base[id]} />
      </p>
      <div role="status">
        {issue ? (
          <p className="rd">{t[issue]}</p>
        ) : taken.length ? (
          <p className="am">
            {t.conflict(taken.map((row) => row.label).join("、"))}。{t.taken}
          </p>
        ) : (
          <p>{t.hint}</p>
        )}
      </div>
      {!issue && warning && <p className="am">{t.possible(warning)}</p>}
      {id === "close" && <p>{t.closeWarning}</p>}
      {id === "termClose" && <p>{t.terminalWarning}</p>}
      <div className="bs">
        {map[id] && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void commit(assign(map, entry, null, mac))}
          >
            {t.release}
          </Button>
        )}
        <span className="sp" />
        <Button disabled={busy} onClick={close}>
          {t.cancel}
        </Button>
        {swapped && !issue && (
          <Button disabled={busy} onClick={() => void commit(swapped)}>
            {t.swap}
          </Button>
        )}
        <Button
          kind="primary"
          disabled={busy || !apply || map[id] === value}
          onClick={() => void commit(apply)}
        >
          {taken.length ? t.replace : t.save}
        </Button>
      </div>
    </Sheet>
  );
}

function KeyRow({ entry, save, busy }: { entry: Command; save: Save; busy: boolean }) {
  const { map, base } = useKeys();
  const [mode, set] = useState<"record" | "restore">();
  const id = entry.id;
  const reset = () => {
    if (conflicts(map, entry, base[id] ?? null).length) set("restore");
    else void save({ ...map, [id]: base[id] ?? null });
  };
  return (
    <>
      {map[id] !== base[id] && (
        <Button size="sm" aria-label={t.defaultTitle(entry.label)} onClick={reset} disabled={busy}>
          {t.reset}
        </Button>
      )}
      <button
        type="button"
        className="oc-key-edit"
        aria-label={t.record(entry.label)}
        disabled={busy}
        onClick={() => set("record")}
      >
        <Chord value={map[id]} />
      </button>
      {mode && (
        <Recording
          entry={entry}
          close={() => set(undefined)}
          restore={mode === "restore"}
          save={save}
          busy={busy}
        />
      )}
    </>
  );
}
function Tools({ save, ask, busy }: { save: Save; ask: Ask; busy: boolean }) {
  const { base, map, mac, valid } = useKeys(),
    { shell } = useClient(),
    toast = useToast();
  const platform = mac ? "mac" : "win";
  async function load(file: File) {
    const data = ShortcutFile.parse(jsonData(await readText(file)));
    if (data.platform !== platform) throw new Error("platform");
    const next = { ...base, ...data.bindings };
    if (!legal(next, mac)) return toast(t.duplicate);
    const changed = shortcuts.filter((row) => next[row.id] !== map[row.id]);
    const detail = changed
      .map((row) => `${row.label}　${display(next[row.id]).join(" + ") || t.empty}`)
      .join("\n");
    ask(
      {
        title: t.load,
        body: t.changed(changed.length) + (map.allow !== next.allow ? t.approvalChanged : ""),
        detail,
        confirm: t.save,
      },
      () => save(next),
    );
  }
  async function download() {
    try {
      await shell.exportPreferences({ version: 1, platform, bindings: map });
    } catch {
      toast(t.exportError);
    }
  }
  return (
    <div className="sr oc-key-tools">
      <span>
        {t.guide}
        <small>
          {t[platform]}　{valid ? t.native : t.invalidSaved}
        </small>
      </span>
      <div className="v">
        <PickFile label={t.import} accept=".json" error={t.invalid} onPick={load} />
        <Button size="sm" disabled={busy} onClick={() => void download()}>
          {t.export}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            ask({ title: t.resetAsk, body: t.resetBody, confirm: t.reset }, () => save(base))
          }
        >
          {t.all}
        </Button>
      </div>
    </div>
  );
}

export function useKeyGroups(prefs: Prefs, ask: Ask) {
  const { settings, saving } = prefs;
  const keys = useKeys();
  const { base, mac, map } = keys;
  const save: Save = async (next) =>
    legal(next, mac) &&
    prefs.save({
      shortcuts: { ...settings.shortcuts, [mac ? "mac" : "win"]: changes(base, next) },
    });
  const groups = Object.entries(Object.groupBy(shortcuts, (row) => row.group)).map(
    ([label, entries]) =>
      group(
        label,
        ...(entries ?? []).map((entry) => {
          const keywords = [base[entry.id], map[entry.id]].flatMap((v) => [
            v ?? "",
            display(v).join(" + "),
            display(v).join(""),
            display(v).join("+"),
            display(v).join(" "),
          ]);
          const warning = commonOwners(map[entry.id], mac);
          const setting = row(
            entry.label,
            <KeyRow entry={entry} save={save} busy={saving} />,
            warning ? t.possible(warning) : "",
            ...keywords,
          );
          return { ...setting, id: `shortcut-${entry.id}` };
        }),
      ),
  );
  groups.unshift(
    group("", {
      id: t.guide,
      text: [t.guide, t.all, t.import, t.export, t.native].join(" "),
      content: <Tools save={save} ask={ask} busy={saving} />,
    }),
  );
  const capture = shortcuts.find((entry) => entry.id === "capture");
  return {
    groups,
    send: sendChoice(keys, save, ask),
    capture: capture && <KeyRow entry={capture} save={save} busy={saving} />,
  };
}
function sendChoice({ map, mac }: Bindings, save: Save, ask: Ask) {
  const modes = ["enter", "mod_enter"] as const;
  const mode = modes.find((name) => map.send === defaults(mac, name).send);
  if (!mode) return row(w.sendKey, <Chord value={map.send} />, t.guide);
  return choice(
    w.sendKey,
    mode,
    [
      ["enter", w.enter],
      ["mod_enter", w.modEnter(mac ? w.mac : w.windows)],
    ],
    (v) => {
      if (mode === v) return;
      const { next, moved } = sendLayout(map, mac, v);
      if (!moved.length) return void save(next);
      ask(
        {
          title: w.sendKey,
          body: `${t.conflict(moved.map((c) => c.label).join("、"))}。${t.taken}`,
          confirm: t.replace,
        },
        () => save(next),
      );
    },
  );
}
