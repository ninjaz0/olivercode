import {
  TextProtocol as Protocol,
  projectKey,
  type TextProtocol,
  type TextService,
  textAddresses,
} from "@olivercode/contracts";
import { useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useApp } from "../app/store.ts";
import { Button, IconButton, Spinner, Toggle } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { group, item } from "../pages/settings/Controls.tsx";
import { shared } from "../pages/settings/text.ts";
import { usePreferences } from "../pages/settings/useAction.ts";
import { useServices } from "./models.ts";
import { problem, w } from "./text.ts";
import "./style.css";

const identity = (row: TextService) => ({ serviceId: row.serviceId, revision: row.revision });
function Editor({ row, close }: { row?: TextService; close: () => void }) {
  const { text } = useClient();
  const toast = useToast();
  const [protocol, setProtocol] = useState<TextProtocol>(row?.protocol ?? "openai");
  const [address, setAddress] = useState(row?.address ?? textAddresses.openai);
  const [name, setName] = useState(row?.name ?? "");
  const [modelId, choose] = useState(row?.modelId ?? "");
  const [enabled, enable] = useState(row?.enabled ?? true);
  const [models, setModels] = useState<string[]>();
  const [busy, working] = useState(false);
  const [remove, confirm] = useState(false);
  const [forget, clear] = useState(false);
  const [error, fail] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const label = row ? w.edit : w.add;
  const stored = row && row.storage !== "none" && row.storage !== "missing";
  const previous = row && identity(row);
  const reset = () => {
    setModels(undefined);
    fail("");
  };
  const run = async (action: "refresh" | "save" | "remove") => {
    if (busy) return;
    const key = field.current?.value.trim() || (forget ? "" : undefined);
    const input = { previous, address: address.trim(), protocol, key };
    working(true);
    fail("");
    try {
      if (action === "refresh") {
        setModels(undefined);
        const items = await text.models(input);
        setModels(items);
        if (!modelId && items[0]) choose(items[0]);
        return;
      }
      if (action === "remove" && previous) await text.remove(previous);
      else {
        const result = await text.save({
          ...input,
          name: name.trim() || w.protocols[protocol],
          modelId: modelId.trim(),
          enabled,
        });
        if (result.storage === "memory") toast(w.memory);
        else if (enabled && (!row || row.modelId !== modelId)) toast(w.ready);
      }
      if (field.current) field.current.value = "";
      close();
    } catch (error) {
      fail(problem(error));
    } finally {
      working(false);
    }
  };
  return (
    <Sheet
      label={label}
      width={510}
      onClose={() => {
        if (!busy) close();
      }}
      className="oc-writer"
    >
      <div className="f">
        <h3>{label}</h3>
        <span className="sp" />
        <IconButton icon="x" label={w.cancel} onClick={close} disabled={busy} />
      </div>
      <fieldset disabled={busy}>
        <label>
          {w.protocol}
          <select
            className="fld"
            disabled={!!row}
            value={protocol}
            onChange={(e) => {
              const next = Protocol.parse(e.target.value);
              setProtocol(next);
              setAddress(textAddresses[next]);
              choose("");
              reset();
              if (field.current) field.current.value = "";
            }}
          >
            {Protocol.options.map((id) => (
              <option key={id} value={id}>
                {w.protocols[id]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {w.name}
          <input
            className="fld"
            value={name}
            placeholder={w.protocols[protocol]}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          {w.address}
          <input
            className="fld"
            readOnly={!!row}
            value={address}
            spellCheck={false}
            maxLength={2048}
            title={row ? w.editAddress : undefined}
            onChange={(e) => {
              setAddress(e.target.value);
              reset();
              if (field.current) field.current.value = "";
            }}
          />
        </label>
        <label>
          {w.key}
          <input
            autoComplete="new-password"
            className="fld"
            type="password"
            ref={field}
            maxLength={8192}
            disabled={forget}
            placeholder={
              stored && !forget ? w.keep : protocol === "compatible" ? w.optional : w.key
            }
            onChange={reset}
          />
        </label>
        {stored && protocol === "compatible" && (
          <label>
            {w.forget}
            <input
              type="checkbox"
              checked={forget}
              onChange={(e) => {
                clear(e.target.checked);
                reset();
                if (field.current) field.current.value = "";
              }}
            />
          </label>
        )}
        <div className="f">
          <label className="sp">
            {w.model}
            <input
              className="fld"
              spellCheck={false}
              value={modelId}
              maxLength={256}
              onChange={(e) => choose(e.target.value)}
            />
          </label>
          <Button size="sm" onClick={() => void run("refresh")} disabled={!address.trim()}>
            {w.refresh}
          </Button>
        </div>
        {models && (
          <>
            <label>
              {w.select}
              <select
                className="fld"
                value={models.includes(modelId) ? modelId : ""}
                onChange={(e) => choose(e.target.value)}
              >
                <option disabled value="">
                  {w.select}
                </option>
                {models.map((id) => (
                  <option key={id}>{id}</option>
                ))}
              </select>
            </label>
            <span className="t12 k2" role="status">
              {models.includes(modelId) ? w.checked : w.noMatch}
            </span>
          </>
        )}
        <div className="f">
          {w.enable}
          <span className="sp" />
          <Toggle label={w.enable} checked={enabled} onChange={enable} />
        </div>
        <span className="t12 k2">{window.olivercode ? w.privacy : w.demo}</span>
        {error && (
          <span role="alert" className="rd">
            {error}
          </span>
        )}
        <div className="f">
          {row && (
            <Button kind="danger" onClick={() => (remove ? void run("remove") : confirm(true))}>
              {remove ? w.removeConfirm : w.remove}
            </Button>
          )}
          <span className="sp" />
          {busy && <Spinner />}
          <Button onClick={close}>{w.cancel}</Button>
          <Button
            kind="primary"
            disabled={!modelId.trim() || !address.trim()}
            onClick={() => void run("save")}
          >
            {w.save}
          </Button>
        </div>
      </fieldset>
    </Sheet>
  );
}
function Services() {
  const { result, retry } = useServices();
  const [edit, open] = useState<TextService | "new">();
  const [busy, setBusy] = useState(false);
  const { text } = useClient();
  const toast = useToast();
  const change = async (row: TextService, enabled: boolean) => {
    if (busy) return;
    if (enabled && row.storage === "missing") {
      open(row);
      return;
    }
    const { address, protocol, modelId, name } = row;
    setBusy(true);
    try {
      await text.save({ previous: identity(row), address, protocol, modelId, name, enabled });
    } catch (e) {
      toast(problem(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="sr">
        <span>{w.group}</span>
        <span className="v">
          {result === null ? (
            <Button size="sm" onClick={() => void retry()}>
              {shared.retry}
            </Button>
          ) : !result ? (
            <Spinner />
          ) : (
            <Button size="sm" onClick={() => open("new")}>
              {w.add}
            </Button>
          )}
        </span>
      </div>
      {result?.map((row) => (
        <div className="sr" key={row.serviceId}>
          <span className="el">
            {row.name}
            <small>
              {w.protocols[row.protocol]} · {row.modelId}
              {row.storage === "memory"
                ? ` · ${w.memory}`
                : row.storage === "missing"
                  ? ` · ${w.missing}`
                  : ""}
            </small>
          </span>
          <span className="v">
            <IconButton icon="pen" label={`${w.edit} ${row.name}`} onClick={() => open(row)} />
          </span>
          <Toggle
            label={`${w.enable} ${row.name}`}
            checked={row.enabled}
            onChange={(v) => void change(row, v)}
          />
        </div>
      ))}
      {edit && <Editor row={edit === "new" ? undefined : edit} close={() => open(undefined)} />}
    </>
  );
}

function Instructions() {
  const {
    settings: { titleInstructions: rules },
    save,
    saving,
  } = usePreferences();
  const projects = useApp((s) => s.projects);
  const [draft, edit] = useState<typeof rules>();
  const [dir, scope] = useState("");
  const key = projectKey(draft?.projects, dir);
  const paths = new Set([...projects.keys(), ...Object.keys(rules.projects)]);
  return (
    <>
      <div className="sr">
        <span>{w.instruction}</span>
        <span className="v">
          <Button
            size="sm"
            aria-label={w.instruction}
            onClick={() => {
              scope("");
              edit(rules);
            }}
          >
            {w.configure}
          </Button>
        </span>
      </div>
      {draft && (
        <Sheet
          label={w.instruction}
          width={480}
          className="oc-writer"
          onClose={() => edit(undefined)}
        >
          <h3>{w.instruction}</h3>
          <label>
            {w.scope}
            <select value={dir} className="fld" onChange={(e) => scope(e.target.value)}>
              <option value="">{w.global}</option>
              {[...paths].map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
          </label>
          <textarea
            aria-label={w.rule}
            className="fld"
            rows={4}
            value={dir ? (draft.projects[key] ?? "") : draft.global}
            placeholder={dir ? w.inherit : w.example}
            maxLength={2000}
            onChange={(e) => {
              const value = e.target.value;
              if (!dir) return edit({ ...draft, global: value });
              const projects = { ...draft.projects };
              if (value) projects[key] = value;
              else delete projects[key];
              edit({ ...draft, projects });
            }}
          />
          <div className="f">
            <span className="sp" />
            <Button onClick={() => edit(undefined)}>{w.cancel}</Button>
            <Button
              kind="primary"
              disabled={saving}
              onClick={() =>
                void save({ titleInstructions: draft }).then((ok) => {
                  if (ok) edit(undefined);
                })
              }
            >
              {w.save}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
export const writingGroup = () =>
  group(
    w.group,
    item(w.group, <Services />, w.keywords),
    item(w.instruction, <Instructions />, w.ruleKeywords),
  );
