import type { AppSettings } from "@olivercode/contracts";
import { useState } from "react";
import { useApp } from "../../../app/store.ts";
import { Button } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { baseName, pathKey } from "../operations.ts";
import { shared } from "../text.ts";
import { details, voiceText as w } from "./text.ts";

export type Voice = AppSettings["voice"];
export type Change = (patch: Partial<Voice>) => Promise<boolean>;

export function Words({
  voice,
  change,
  folder = false,
}: {
  voice: Voice;
  change: Change;
  folder?: boolean;
}) {
  const projects = useApp((s) => s.projects);
  const dirs = new Map(Object.keys(voice.folderWords).map((dir) => [pathKey(dir), dir]));
  for (const { projectDir } of projects.values())
    if (!dirs.has(pathKey(projectDir))) dirs.set(pathKey(projectDir), projectDir);
  const [selected, select] = useState<string>();
  const dir = folder ? (selected ?? dirs.values().next().value) : undefined;
  const values = dir ? (voice.folderWords[dir] ?? []) : voice.words;
  const label = folder ? w.folderWords : w.words;
  const [draft, edit] = useState<string>();
  const [saving, setSaving] = useState(false);
  const words = [
    ...new Set(
      draft
        ?.split(/\r\n?|\n/)
        .map((word) => word.trim())
        .filter(Boolean),
    ),
  ];
  const invalid = words.length > 200 || words.some((word) => word.length > 40);
  async function save() {
    if (saving || invalid) return;
    const folderWords = { ...voice.folderWords };
    if (dir) {
      if (words.length) folderWords[dir] = words;
      else delete folderWords[dir];
    }
    setSaving(true);
    if (await change(dir ? { folderWords } : { words })) edit(undefined);
    setSaving(false);
  }
  return (
    <div className="sr">
      <span>
        {label}
        {folder && !dir && <small>{details.noFolders}</small>}
      </span>
      <span className="v">
        {dir && (
          <Select
            label={w.folder}
            value={dir}
            options={[...dirs.values()].map((value) => ({
              value,
              label: value,
              hint: baseName(value),
            }))}
            onChange={select}
          />
        )}
        {(!folder || dir) && (
          <>
            {values.length > 0 && <span className="k2">{details.number(values.length)}</span>}
            <Button size="sm" onClick={() => edit(values.join("\n"))}>
              {w.edit}
            </Button>
          </>
        )}
      </span>
      {draft !== undefined && (
        <Sheet
          label={label}
          onClose={() => {
            if (!saving) edit(undefined);
          }}
          className="settings-action voice-words"
          width={460}
        >
          <h3>{label}</h3>
          {dir && <p className="path m">{dir}</p>}
          <label className="fg">
            <span>{w.wordGuide}</span>
            <textarea
              className="fld"
              value={draft}
              spellCheck={false}
              rows={7}
              onChange={(e) => edit(e.target.value)}
              aria-invalid={invalid}
            />
          </label>
          {invalid && (
            <span className="rd" role="alert">
              {w.invalidWords}
            </span>
          )}
          <div className="bs">
            <Button disabled={saving} onClick={() => edit(undefined)}>
              {w.cancel}
            </Button>
            <Button kind="primary" disabled={saving || invalid} onClick={() => void save()}>
              {saving ? shared.saving : w.save}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
