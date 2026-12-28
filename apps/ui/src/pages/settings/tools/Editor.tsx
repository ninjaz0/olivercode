import type {
  ConnectCandidate,
  ConnectDraft,
  ConnectPreview,
  ConnectServer,
} from "@olivercode/contracts";
import { useState } from "react";
import { Button, Icon, IconButton, Segmented, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { toggle } from "../Controls.tsx";
import { catalog } from "./catalog.ts";
import { type Key, keyOf, type Manage } from "./model.ts";
import { w } from "./text.ts";

interface Value {
  id: string;
  name: string;
  variable?: string;
  value: string;
}
const fresh: ConnectDraft = {
  name: "",
  note: "",
  fields: [],
  start: "onDemand",
  remind: true,
  target: { kind: "url", url: "" },
};
const emptyLogin = { issuer: "", authorize: "", token: "", clientId: "", scope: "" };
function field(
  label: string,
  value: string,
  set: (value: string) => void,
  placeholder = "",
  secret = false,
) {
  return (
    <label className="fg">
      <span>{label}</span>
      <input
        className="fld"
        type={secret ? "password" : "text"}
        autoComplete={secret ? "new-password" : "off"}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}
export function Editor({
  manage,
  server,
  candidate,
  close,
  saved,
}: {
  manage: Manage;
  server?: ConnectServer;
  candidate?: ConnectCandidate;
  close: () => void;
  saved: (next: Key) => void;
}) {
  const original = server?.draft ?? candidate?.draft ?? fresh;
  const { target } = original;
  const [name, setName] = useState(original.name),
    [note, setNote] = useState(original.note);
  const [local, setLocal] = useState(target.kind === "local");
  const [command, setCommand] = useState(target.kind === "local" ? target.command : ""),
    [args, setArgs] = useState(target.kind === "local" ? target.args.join("\n") : "");
  const [url, setUrl] = useState(target.kind === "url" ? target.url : "");
  const [oauth, setOAuth] = useState(target.kind === "url" ? target.oauth : undefined);
  const [remind, setRemind] = useState(original.remind),
    [start, setStart] = useState(original.start);
  const [fields, setFields] = useState<Value[]>(() =>
    original.fields.map((f) => ({ ...f, id: crypto.randomUUID(), value: "" })),
  );
  const [plan, setPlan] = useState<ConnectPreview>();
  const { api, act, busy } = manage;
  function update(id: string, patch: Partial<Value>) {
    setFields(fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }
  const preview = () =>
    act(async () => {
      const draft: ConnectDraft = {
        name: name.trim(),
        note: note.trim(),
        remind,
        start,
        fields: fields.map((f) => ({ name: f.name.trim(), variable: f.variable?.trim() })),
        target: local
          ? { kind: "local", command: command.trim(), args: args.split(/\r?\n/).filter(Boolean) }
          : {
              kind: "url",
              url: url.trim(),
              oauth: oauth && { ...oauth, scope: oauth.scope?.trim() || undefined },
            },
      };
      setPlan(await api.preview({ draft, replace: server && keyOf(server) }));
    });
  const save = () =>
    act(async () => {
      if (!plan) return;
      try {
        const next = await api.save({
          planId: plan.planId,
          values: fields
            .filter((f) => f.variable === undefined)
            .map((f) => ({ name: f.name.trim(), value: f.value })),
        });
        setFields([]);
        saved(next);
      } catch (e) {
        setPlan(undefined);
        throw e;
      }
    });
  const label = plan ? w.preview : server ? w.edit : w.add;
  const valid =
    name.trim() &&
    (local ? command.trim() : url.trim()) &&
    fields.every(
      (f) => f.name.trim() && (f.variable === undefined ? f.value : f.variable.trim()),
    ) &&
    (local || !oauth || (oauth.issuer && oauth.authorize && oauth.token && oauth.clientId));
  return (
    <Sheet
      label={label}
      width={510}
      className="settings-action oc-connect-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <fieldset disabled={busy} key={plan?.planId ?? "edit"}>
        <h3>{label}</h3>
        {plan ? (
          <>
            <b>{plan.draft.name}</b>
            <div className="path m" dir="ltr">
              {plan.draft.target.kind === "local"
                ? [plan.executable, ...plan.draft.target.args]
                    .map((a) => JSON.stringify(a))
                    .join(" ")
                : plan.draft.target.url}
            </div>
            {oauth && !local && (
              <div className="path m" dir="ltr">
                {[oauth.issuer, oauth.authorize, oauth.token, oauth.clientId, oauth.scope]
                  .filter(Boolean)
                  .join("\n")}
              </div>
            )}
            {!!plan.draft.fields.length && (
              <div className="path m">
                {plan.draft.fields.map((f) => `${f.name} ← ${f.variable ?? w.secret}`).join("\n")}
              </div>
            )}
            <p>{start === "session" ? w.eager : w.lazy}</p>
            <p>{local ? w.localWarning : w.remoteWarning}</p>
            <div className="bs">
              <Button onClick={() => setPlan(undefined)}>{w.back}</Button>
              <Button kind="primary" onClick={save}>
                {busy && <Spinner />}
                {w.save}
              </Button>
            </div>
          </>
        ) : (
          <>
            {!server &&
              !candidate &&
              !name &&
              !url &&
              !command &&
              !note &&
              !local &&
              !fields.length &&
              !oauth && (
                <section className="oc-connect-catalog" aria-label={w.popular}>
                  {catalog.map(({ name, note, target }) => (
                    <Button
                      size="sm"
                      key={name}
                      title={note}
                      onClick={() => {
                        setName(name);
                        setNote(note);
                        setLocal(target.kind === "local");
                        if (target.kind === "url") setUrl(target.url);
                        else {
                          setCommand(target.command);
                          setArgs(target.args.join("\n"));
                        }
                      }}
                    >
                      {name}
                    </Button>
                  ))}
                </section>
              )}
            {candidate?.incomplete && !candidate.privateNames?.length && <p>{w.importHint}</p>}
            {!!candidate?.privateNames?.length && (
              <p>
                {local ? w.privEnv : w.privPath} <bdi>{candidate.privateNames.join("、")}</bdi>
              </p>
            )}
            {server && <p>{w.replace}</p>}
            <Segmented
              label={w.mode}
              options={[
                { value: "url", label: w.remote },
                { value: "local", label: w.local },
              ]}
              value={local ? "local" : "url"}
              onChange={(v) => {
                setLocal(v === "local");
                setFields([]);
              }}
            />
            <div className="oc-connect-pair">
              {field(w.name, name, setName)}
              {field(w.note, note, setNote, w.noteHint)}
            </div>
            {local ? (
              <>
                {field(w.command, command, setCommand)}
                <label className="fg">
                  <span>{w.arguments}</span>
                  <textarea
                    className="fld m"
                    dir="ltr"
                    rows={3}
                    value={args}
                    spellCheck={false}
                    onChange={(e) => setArgs(e.target.value)}
                  />
                </label>
              </>
            ) : (
              field(w.url, url, setUrl)
            )}
            {!candidate?.privateNames?.length && <p className="t12">{w.privateArgs}</p>}
            <div className="sr">
              <b>
                {local
                  ? w.fields
                  : fields.some((f) => f.name.startsWith("MCP_PATH_"))
                    ? w.headersAndPath
                    : w.headers}
              </b>
              <span className="v">
                <Button
                  size="sm"
                  disabled={fields.length >= 24}
                  onClick={() =>
                    setFields([...fields, { id: crypto.randomUUID(), name: "", value: "" }])
                  }
                >
                  <Icon name="plus" size="xs" />
                  {w.append}
                </Button>
              </span>
            </div>
            {fields.map((f) => (
              <div className="oc-connect-field" key={f.id}>
                <div className="sr">
                  <Segmented
                    label={w.source}
                    size="sm"
                    options={[
                      { value: "value", label: w.secret },
                      { value: "variable", label: w.variable },
                    ]}
                    value={f.variable === undefined ? "value" : "variable"}
                    onChange={(v) =>
                      update(f.id, { variable: v === "variable" ? "" : undefined, value: "" })
                    }
                  />
                  <span className="v">
                    <IconButton
                      size="sm"
                      label={w.delete}
                      icon="x"
                      onClick={() => setFields(fields.filter((x) => x.id !== f.id))}
                    />
                  </span>
                </div>
                <div className="oc-connect-pair">
                  {field(
                    !local && f.name.startsWith("MCP_PATH_") ? w.pathField : w.field,
                    f.name,
                    (name) => update(f.id, { name }),
                    local ? "API_KEY" : "X-Api-Key",
                  )}
                  {f.variable === undefined
                    ? field(w.value, f.value, (value) => update(f.id, { value }), "", true)
                    : field(w.variableName, f.variable, (variable) => update(f.id, { variable }))}
                </div>
              </div>
            ))}
            {!local && (
              <details open={!!oauth || undefined}>
                <summary>{w.more}</summary>
                <p>{w.autoLogin}</p>
                {toggle(w.oauth, !!oauth, (v) => setOAuth(v ? emptyLogin : undefined)).content}
                {!local && oauth && (
                  <>
                    {field(w.issuer, oauth.issuer, (issuer) => setOAuth({ ...oauth, issuer }))}
                    {field(w.authorize, oauth.authorize, (authorize) =>
                      setOAuth({ ...oauth, authorize }),
                    )}
                    {field(w.token, oauth.token, (token) => setOAuth({ ...oauth, token }))}
                    <div className="oc-connect-pair">
                      {field(w.clientId, oauth.clientId, (clientId) =>
                        setOAuth({ ...oauth, clientId }),
                      )}
                      {field(w.scopeHint, oauth.scope ?? "", (scope) =>
                        setOAuth({ ...oauth, scope }),
                      )}
                    </div>
                  </>
                )}
                {toggle(w.remind, remind, setRemind).content}
              </details>
            )}
            {
              toggle(w.eager, start === "session", (v) => setStart(v ? "session" : "onDemand"))
                .content
            }
            <div className="bs">
              <Button onClick={close}>{w.cancel}</Button>
              <Button kind="primary" disabled={!valid} onClick={preview}>
                {busy && <Spinner />}
                {w.preview}
              </Button>
            </div>
          </>
        )}
      </fieldset>
    </Sheet>
  );
}
