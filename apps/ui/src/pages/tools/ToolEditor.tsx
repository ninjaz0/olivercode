import { Blank, type BlankType, type ToolManifest } from "@olivercode/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { useApp } from "../../app/store.ts";
import { Button, Icon, IconButton, Segmented, Spinner, Toggle } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { pickers } from "./actions.ts";
import { Badge, options, sizeLabel, symbols, useOperation } from "./common.tsx";
import { basename, changePrompts, type Draft, draftError, setType } from "./model.ts";
import { afters, categories, errorText, fields, permissions, t } from "./text.ts";

// Splitting text into spans changes glyph positions at wrap boundaries. Paint ranges
// on one text node so Chromium shapes the same full lines as the native textarea.
function BlankHighlights({ value }: { value: string }) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = layer.current?.firstChild;
    if (!node) return;
    const name = "tool-blank";
    const ranges: StaticRange[] = [];
    const marks = CSS.highlights.get(name) ?? new Highlight();
    for (const match of value.matchAll(/\{([^{}\r\n]{1,20})\}/g)) {
      const range = new StaticRange({
        startContainer: node,
        startOffset: match.index,
        endContainer: node,
        endOffset: match.index + match[0].length,
      });
      ranges.push(range);
      marks.add(range);
    }
    CSS.highlights.set(name, marks);
    return () => {
      for (const range of ranges) marks.delete(range);
      if (!marks.size) CSS.highlights.delete(name);
    };
  }, [value]);
  return <div ref={layer} className="hlb" aria-hidden="true">{`${value}\n`}</div>;
}

interface Editing {
  draft: Draft;
  change: (draft: Draft) => void;
}
function Prompt({ draft, change, index, remove }: { index: number; remove: () => void } & Editing) {
  const [menu, setMenu] = useState<Anchor>();
  const area = useRef<HTMLTextAreaElement>(null);
  const { prompts, blanks } = draft.manifest;
  const value = prompts[index] ?? "";
  function insert(type: BlankType) {
    const at = area.current?.selectionStart ?? value.length;
    const end = area.current?.selectionEnd ?? at;
    let n = 1;
    while (blanks.some((b) => b.name === t.blankName(n))) n++;
    const name = t.blankName(n);
    const blank = setType(Blank.parse({ type: "text", name }), type);
    const next = `${value.slice(0, at)}{${name}}${value.slice(end)}`;
    change(changePrompts(draft, prompts.with(index, next), blank));
    setMenu(undefined);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at + 1, at + 1 + name.length);
    });
  }
  return (
    <div className="gp tools-step">
      <div className="tl">
        <b className="n">{prompts.length > 1 ? t.step(index + 1) : t.prompt}</b>
        <span className="sp" />
        <Button
          size="sm"
          disabled={blanks.length >= 40}
          onClick={(e) => setMenu(anchorOf(e.currentTarget))}
        >
          <Icon name="plus" size="xs" />
          {t.blank}
        </Button>
        {prompts.length > 1 && <IconButton icon="x" size="sm" label={t.delStep} onClick={remove} />}
      </div>
      <div className="hlw">
        <BlankHighlights value={value} />
        <textarea
          ref={area}
          className="hlt"
          spellCheck={false}
          value={value}
          aria-label={t.prompts}
          placeholder={t.placeholder}
          onChange={(e) => change(changePrompts(draft, prompts.with(index, e.target.value)))}
        />
      </div>
      {menu && (
        <Popover anchor={menu} width={170} label={t.blank} onClose={() => setMenu(undefined)}>
          {options(fields).map(({ value, label }) => (
            <button key={value} className="mi" type="button" onClick={() => insert(value)}>
              {label}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}

function BlankConfig({ blank, update }: { blank: Blank; update: (next: Blank) => void }) {
  const { name, type, value, options: items, sentence } = blank;
  const distinct = [...new Set(items.filter((s) => s.trim()))];
  return (
    <div className="sr">
      <b className="el" title={name}>
        {name}
      </b>
      <Segmented
        value={type}
        size="sm"
        label={t.type(name)}
        options={options(fields)}
        onChange={(kind) => update(setType(blank, kind))}
      />
      <div className="v">
        {type === "file" ? (
          <span className="k3 t12">{t.fileHint}</span>
        ) : type === "pick" ? (
          <div className="tools-options">
            <input
              className="fld sm"
              value={items.join("、")}
              placeholder={t.choicesHint}
              aria-label={t.choices(name)}
              onChange={(e) => {
                const next = e.target.value.split("、");
                update({ ...blank, options: next, value: next[items.indexOf(value)] ?? "" });
              }}
            />
            <select
              className="fld sm"
              value={value}
              aria-label={t.default(name)}
              onChange={(e) => update({ ...blank, value: e.target.value })}
            >
              <option value="">{t.chooseDefault}</option>
              {distinct.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
        ) : type === "switch" ? (
          <>
            <input
              className="fld sm"
              value={sentence}
              placeholder={t.switchHint}
              aria-label={t.switchHint}
              onChange={(e) => update({ ...blank, sentence: e.target.value })}
            />
            <Toggle
              label={t.defaultOn}
              checked={value === "true"}
              onChange={(on) => update({ ...blank, value: String(on) })}
            />
          </>
        ) : type === "long" ? (
          <textarea
            className="fld sm"
            rows={2}
            placeholder={t.defaultHint}
            aria-label={t.default(name)}
            value={value}
            onChange={(e) => update({ ...blank, value: e.target.value })}
          />
        ) : (
          <input
            className="fld sm"
            placeholder={t.defaultHint}
            aria-label={t.default(name)}
            value={value}
            onChange={(e) => update({ ...blank, value: e.target.value })}
          />
        )}
      </div>
    </div>
  );
}

function FileEditor({ draft, change }: Editing) {
  const client = useClient();
  const toast = useToast();
  const { busy, run } = useOperation();
  const { files, additions, removals } = draft;
  const add = (folder: boolean) =>
    run(async () => {
      const dialog = pickers(client);
      const paths = folder
        ? [(await dialog.pickFolder({})).path]
        : (await dialog.pickFiles({ multiple: true })).paths;
      const next = [...additions];
      for (const source of paths) {
        if (!source) continue;
        const path = basename(source);
        if (
          [...files, ...next].some(
            (f) => f.path.normalize().toUpperCase() === path.normalize().toUpperCase(),
          )
        ) {
          toast(errorText({ code: "duplicate_tool_file" }));
          return;
        }
        next.push({ source, path, folder });
      }
      if (next.length !== additions.length) change({ ...draft, dirty: true, additions: next });
    });
  return (
    <div className="gp">
      {files.map((f) => (
        <div className="sr" key={f.path}>
          <Icon name="file" />
          <b className="el" title={f.path}>
            {f.path}
          </b>
          <span className="v k3 n t12">
            {sizeLabel(f.size)}
            <IconButton
              icon="x"
              size="sm"
              label={t.dropFile(f.path)}
              onClick={() =>
                change({
                  ...draft,
                  files: files.filter((x) => x !== f),
                  removals: [...removals, f.path],
                  dirty: true,
                })
              }
            />
          </span>
        </div>
      ))}
      {additions.map((f) => (
        <div className="sr" key={f.path}>
          <Icon name={f.folder ? "folder" : "file"} />
          <b className="el" title={f.path}>
            {f.path}
          </b>
          <span className="v k3 t12">
            {t.pending}
            <IconButton
              icon="x"
              size="sm"
              label={t.dropFile(f.path)}
              onClick={() =>
                change({ ...draft, additions: additions.filter((x) => x !== f), dirty: true })
              }
            />
          </span>
        </div>
      ))}
      <div className="sr tools-wrap">
        <Button size="sm" disabled={busy} onClick={() => add(false)}>
          <Icon name="plus" size="xs" />
          {t.addFile}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => add(true)}>
          <Icon name="folder" size="xs" />
          {t.addFolder}
        </Button>
        <span className="v k3 t12">{t.fileTip}</span>
      </div>
    </div>
  );
}

export function ToolEditor({
  draft,
  change,
  back,
  save,
  busy,
}: Editing & { back: () => void; save: () => void; busy: boolean }) {
  const { manifest: m } = draft;
  const agents = useApp((s) => s.agents);
  const choices = new Set(["codex", "claude", "anti", ...agents.keys()]);
  if (m.defaults.agentId) choices.add(m.defaults.agentId);
  const labels = Object.fromEntries([...choices].map((id) => [id, agentName(id)]));
  const [keys, setKeys] = useState(() => m.prompts.map(() => crypto.randomUUID()));
  const steps = useRef<HTMLDivElement>(null);
  function patch(changes: Partial<ToolManifest>) {
    change({ ...draft, dirty: true, manifest: { ...m, ...changes } });
  }
  const defaults = (changes: Partial<ToolManifest["defaults"]>) =>
    patch({ defaults: { ...m.defaults, ...changes } });
  const error = draftError(draft);
  return (
    <>
      <div className="ph">
        <IconButton icon="cl" label={t.back} size="sm" disabled={busy} onClick={back} />
        <b>{draft.toolId ? t.header : t.new}</b>
        <span className="sp" />
        <Button size="sm" kind="primary" disabled={busy || !m.name.trim()} onClick={save}>
          {busy ? <Spinner /> : null}
          {t.save}
        </Button>
      </div>
      <div className="pb tools-editor" inert={busy}>
        <div className="tools-editor-inner">
          <div className="f tools-about">
            <Badge manifest={m} large />
            <div>
              <input
                className="fld"
                maxLength={40}
                aria-label={t.name}
                placeholder={t.name}
                value={m.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
              <input
                className="fld"
                maxLength={200}
                aria-label={t.description}
                placeholder={t.description}
                value={m.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </div>
            <Segmented
              size="sm"
              label={t.category}
              value={m.category}
              options={options(categories)}
              onChange={(category) => patch({ category, icon: symbols[category] })}
            />
          </div>
          <h5>{t.prompts}</h5>
          <div ref={steps}>
            {keys.map((key, index) => (
              <Prompt
                key={key}
                index={index}
                draft={draft}
                change={change}
                remove={() => {
                  setKeys(keys.filter((k) => k !== key));
                  change(
                    changePrompts(
                      draft,
                      m.prompts.filter((_, i) => i !== index),
                    ),
                  );
                }}
              />
            ))}
          </div>
          <Button
            size="sm"
            disabled={m.prompts.length >= 20}
            onClick={() => {
              setKeys([...keys, crypto.randomUUID()]);
              change(changePrompts(draft, [...m.prompts, ""]));
              requestAnimationFrame(() =>
                steps.current?.lastElementChild?.querySelector("textarea")?.focus(),
              );
            }}
          >
            <Icon name="plus" size="xs" />
            {t.addStep}
          </Button>
          <h5>{t.blank}</h5>
          <div className="gp tools-blanks">
            {m.blanks.length === 0 && <div className="none">{t.noBlanks}</div>}
            {m.blanks.map((blank, i) => (
              <BlankConfig
                key={blank.name}
                blank={blank}
                update={(next) => {
                  const values = { ...draft.values };
                  if (
                    next.type !== blank.type ||
                    (next.type === "pick" && !next.options.includes(String(values[blank.name])))
                  )
                    delete values[blank.name];
                  change({
                    ...draft,
                    dirty: true,
                    values,
                    manifest: { ...m, blanks: m.blanks.with(i, next) },
                  });
                }}
              />
            ))}
          </div>
          {error && error !== t.noPrompt && (
            <p role="alert" className="rd">
              {error}
            </p>
          )}
          <h5>{t.files}</h5>
          <FileEditor draft={draft} change={change} />
          <h5>{t.defaults}</h5>
          <div className="gp tools-defaults">
            <div className="sr">
              {t.agent}
              <div className="v">
                <Segmented
                  label={t.agent}
                  value={m.defaults.agentId ?? ""}
                  size="sm"
                  options={options(labels)}
                  onChange={(agentId) => defaults({ agentId })}
                />
              </div>
            </div>
            <div className="sr">
              {t.permission}
              <div className="v">
                <Segmented
                  label={t.permission}
                  value={m.defaults.permission ?? "ask"}
                  size="sm"
                  options={options(permissions)}
                  onChange={(permission) => defaults({ permission })}
                />
              </div>
            </div>
            <div className="sr">
              {t.after}
              <div className="v">
                <Segmented
                  label={t.after}
                  value={m.defaults.after}
                  size="sm"
                  options={options(afters)}
                  onChange={(after) => defaults({ after })}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
