import { type ProxyCheck, type ProxyState, parseProxy, proxySites } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Segmented } from "../../../kit/basic.tsx";
import { ErrorLine, Loading } from "./controls.tsx";
import { networkText as t } from "./text.ts";

const known = (id: string): id is keyof typeof proxySites => Object.hasOwn(proxySites, id);
export function NetworkProxy({ agents }: { agents: string[] }) {
  const { shell } = useClient();
  const [saved, setSaved] = useState<ProxyState>();
  const [mode, choose] = useState<ProxyState["mode"]>("system");
  const [visible, show] = useState(false);
  const [address, edit] = useState("");
  const [busy, setBusy] = useState<"save" | "test">();
  const [checks, setChecks] = useState<ProxyCheck[]>([]);
  const [error, fail] = useState("");
  const [retry, again] = useState(0);
  useEffect(() => {
    let live = true;
    if (retry) fail("");
    void shell.getProxy({}).then(
      (state) => {
        if (live) {
          setSaved(state);
          choose(state.mode);
        }
      },
      () => {
        if (live) fail(t.unavailable);
      },
    );
    return () => {
      live = false;
    };
  }, [shell, retry]);
  if (!saved)
    return error ? (
      <ErrorLine message={error} retry={() => again(retry + 1)} />
    ) : (
      <Loading>{t.title}</Loading>
    );
  const custom = mode === "manual";
  const sites = [...new Set(agents.filter(known))];
  if (!sites.length) sites.push("codex", "claude");
  const draft = custom ? address.trim() : "";
  // Only an address with an account has something to hide.
  const secret = draft.includes("@");
  const changed = mode !== saved.mode || !!draft;
  const invalid = custom && (draft ? !parseProxy(draft) : !saved.address);
  const clear = () => {
    fail("");
    setChecks([]);
  };
  const run = async (action: "test" | "save") => {
    if (busy || invalid) return;
    setBusy(action);
    clear();
    const input = { mode, address: draft || undefined };
    try {
      if (action === "test") setChecks(await shell.testProxy({ ...input, sites }));
      else {
        setSaved(await shell.setProxy(input));
        edit("");
        show(false);
      }
    } catch {
      fail(action === "test" ? t.testFailed : t.failed);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <>
      <h5>{t.section}</h5>
      <div className="gp ai-proxy">
        <div className="sr">
          <span>
            {t.title}
            {saved.inherited && <small>{t.inherited}</small>}
          </span>
          <span className="v f ai-gap">
            <Segmented
              label={t.title}
              size="sm"
              value={mode}
              options={t.modes}
              onChange={(v) => {
                if (!busy) {
                  choose(v);
                  clear();
                }
              }}
            />
            <Button size="sm" onClick={() => void run("test")} disabled={!!busy || invalid}>
              {busy === "test" ? t.testing : t.test}
            </Button>
          </span>
        </div>
        {(custom || changed) && (
          <div className="sr ai-gap">
            {custom ? (
              <input
                className="fld sm"
                type={secret && !visible ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                aria-label={t.address}
                disabled={!!busy}
                aria-invalid={invalid && !!draft}
                placeholder={saved.address ?? t.example}
                value={address}
                onChange={(e) => {
                  edit(e.target.value);
                  clear();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && changed) void run("save");
                }}
              />
            ) : (
              <span />
            )}
            {secret && (
              <Button size="sm" onClick={() => show(!visible)}>
                {visible ? t.hide : t.show}
              </Button>
            )}
            {changed && (
              <Button
                size="sm"
                kind="primary"
                disabled={invalid || !!busy}
                onClick={() => void run("save")}
              >
                {busy === "save" ? t.saving : t.save}
              </Button>
            )}
          </div>
        )}
        <ErrorLine
          message={
            error ||
            (invalid && draft
              ? t.invalid
              : custom && saved.storage === "missing" && !draft
                ? t.missing
                : undefined)
          }
        />
        {custom && saved.storage === "memory" && <div className="sr k2">{t.memory}</div>}
        <div aria-live="polite">
          {checks.map((c) => (
            <div className="sr t12" key={c.site}>
              <span>
                {c.site}
                <small>
                  {c.route} · {c.ms} {t.ms}
                </small>
              </span>
              <span className="v">{t.result[c.result]}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
