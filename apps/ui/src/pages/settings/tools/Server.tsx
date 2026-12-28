import type { ConnectServer, ConnectTool } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { Button, Icon, IconButton, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { keyOf, type Manage } from "./model.ts";
import { Switch } from "./Switch.tsx";
import { login, w } from "./text.ts";

interface Props {
  server: ConnectServer;
  manage: Manage;
}
function Login({ server: s, manage: { act, api, busy }, clientId }: Props & { clientId?: string }) {
  const signedIn = s.login === "signedIn",
    waiting = s.login === "waiting";
  return (
    <Button
      size="sm"
      disabled={busy || (!signedIn && !waiting && s.needsClient && !clientId?.trim())}
      kind={signedIn || waiting ? undefined : "primary"}
      onClick={() =>
        act(() =>
          signedIn || waiting
            ? api.logout(keyOf(s))
            : api.login({ ...keyOf(s), clientId: clientId?.trim() || undefined }),
        )
      }
    >
      {signedIn ? w.logout : waiting ? w.stopLogin : w.login}
    </Button>
  );
}
export function ServerRow({ server: s, manage, open }: { open: () => void } & Props) {
  const { draft, login: state } = s;
  const needsLogin = draft.remind && state !== "none" && state !== "signedIn";
  const status = s.changed
    ? w.changed
    : !s.tools.length
      ? w.untested
      : s.storage === "missing"
        ? w.missing
        : s.storage === "memory"
          ? w.memory
          : undefined;
  return (
    <div className="sr">
      <span className="k3">
        <Icon name="tool" />
      </span>
      <span>
        <bdi>
          <b>{draft.name}</b>
        </bdi>
        {draft.note && <small>{draft.note}</small>}
        {status && <small>{status}</small>}
      </span>
      <span className="v">
        {needsLogin && s.needsClient && state !== "waiting" ? (
          <Button size="sm" onClick={open}>
            {w.addClient}
          </Button>
        ) : needsLogin ? (
          <Login server={s} manage={manage} />
        ) : (
          <span className="t12 k3">
            {state === "signedIn"
              ? login[state]
              : draft.target.kind === "local"
                ? w.here
                : w.remote}
          </span>
        )}
        <IconButton icon="pen" label={`${w.detail} ${draft.name}`} size="sm" onClick={open} />
        {s.tools.length && !s.changed ? (
          <Switch
            label={draft.name}
            value={s}
            target={{ kind: "server", ...keyOf(s) }}
            manage={manage}
          />
        ) : (
          <Button size="sm" onClick={open}>
            {w.probe}
          </Button>
        )}
      </span>
    </div>
  );
}
function Definition({ tool }: { tool: ConnectTool }) {
  return (
    <details>
      <summary>
        <bdi>{tool.name}</bdi>
      </summary>
      <p dir="auto">{tool.description}</p>
      <div className="path m" dir="ltr">
        {tool.schema}
      </div>
    </details>
  );
}
export function ServerDetails({
  server: s,
  manage,
  edit,
  close,
}: Props & { edit: () => void; close: () => void }) {
  const [review, setReview] = useState<{
    reviewId: string;
    tools: ConnectTool[];
    skipped?: number;
  }>();
  const [clientId, setClientId] = useState("");
  const [probing, setProbing] = useState(false);
  const [slow, setSlow] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { api, busy, act } = manage,
    key = keyOf(s),
    { draft, login: state } = s;
  const { target } = draft;
  useEffect(() => {
    if (!probing || target.kind !== "local") return;
    const timer = setTimeout(() => setSlow(true), 1200);
    return () => clearTimeout(timer);
  }, [probing, target.kind]);
  const probe = () =>
    act(async () => {
      setSlow(false);
      setProbing(true);
      try {
        setReview(await api.probe(key));
      } finally {
        setProbing(false);
      }
    });
  const cancel = () => void api.cancelProbe(key).catch(() => {});
  const needsLogin = state !== "none" && state !== "signedIn" && state !== "expired";
  return (
    <Sheet
      className="settings-action oc-connect-sheet"
      label={draft.name}
      width={525}
      onClose={() => {
        if (probing) cancel();
        else if (!busy) close();
      }}
    >
      <fieldset disabled={busy}>
        <h3>{draft.name}</h3>
        {removing ? (
          <>
            <p>{w.removeText}</p>
            <div className="bs">
              <Button onClick={() => setRemoving(false)}>{w.cancel}</Button>
              <Button
                kind="danger"
                onClick={() =>
                  act(async () => {
                    await api.remove(key);
                    close();
                  })
                }
              >
                {w.removeYes}
              </Button>
            </div>
          </>
        ) : review ? (
          <>
            <p>{review.tools.length ? w.review : w.noTools}</p>
            {!!review.skipped && <p>{w.skipped(review.skipped)}</p>}
            {review.tools.map((t) => (
              <div key={t.name} className="oc-connect-tool">
                <Definition tool={t} />
              </div>
            ))}
            <div className="bs">
              <Button onClick={() => setReview(undefined)}>{w.back}</Button>
              <Button
                kind="primary"
                disabled={!review.tools.length}
                onClick={() =>
                  act(async () => {
                    await api.accept({ ...key, reviewId: review.reviewId });
                    setReview(undefined);
                  })
                }
              >
                {w.accept}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="path m" dir="ltr">
              {target.kind === "url"
                ? target.url
                : [target.command, ...target.args].map((a) => JSON.stringify(a)).join(" ")}
            </div>
            <div className="sr">
              <span>
                {draft.start === "session" ? w.eager : w.lazy}
                {s.storage !== "none" && <small>{w[s.storage]}</small>}
              </span>
              <span className="v">
                <Button size="sm" onClick={edit}>
                  {w.edit}
                </Button>
              </span>
            </div>
            {state !== "none" && (
              <div className="sr">
                <span>
                  {login[state]}
                  {s.loginSite && (
                    <small>
                      {w.loginSite} <bdi dir="ltr">{s.loginSite}</bdi>
                    </small>
                  )}
                  {s.needsClient && state !== "signedIn" && state !== "waiting" && (
                    <label className="fg">
                      <small>{w.noRegistration}</small>
                      <input
                        className="fld"
                        aria-label={w.clientId}
                        value={clientId}
                        placeholder={w.clientId}
                        maxLength={100}
                        autoComplete="off"
                        onChange={(e) => setClientId(e.target.value)}
                      />
                    </label>
                  )}
                </span>
                <span className="v">
                  <Login server={s} manage={manage} clientId={clientId} />
                </span>
              </div>
            )}
            <div className="sr">
              <span>{s.changed ? w.changed : s.tools.length ? w.review : w.untested}</span>
              <span className="v">
                <Button
                  kind={s.changed || !s.tools.length ? "primary" : undefined}
                  disabled={needsLogin}
                  size="sm"
                  onClick={probe}
                >
                  {busy && <Spinner />}
                  {w.probe}
                </Button>
              </span>
            </div>
            {!!s.skipped && <p className="t12">{w.skipped(s.skipped)}</p>}
            {s.tools.length && !s.changed ? (
              <>
                <div className="sr">
                  <b>{draft.name}</b>
                  <span className="v">
                    <Switch
                      label={draft.name}
                      value={s}
                      target={{ kind: "server", ...key }}
                      manage={manage}
                    />
                  </span>
                </div>
                {s.tools.map((t) => (
                  <div className="oc-connect-tool" key={t.name}>
                    <Definition tool={t} />
                    <Switch
                      label={t.name}
                      value={t}
                      target={{ kind: "server", ...key, tool: t.name }}
                      manage={manage}
                    />
                  </div>
                ))}
              </>
            ) : null}
            <div className="bs">
              <Button className="rd" onClick={() => setRemoving(true)}>
                {w.remove}
              </Button>
              <Button kind="primary" onClick={close}>
                {w.done}
              </Button>
            </div>
          </>
        )}
      </fieldset>
      {probing && (
        <div className="sr" role="status">
          <span>{slow ? w.downloading : w.connecting}</span>
          <span className="v">
            <Button size="sm" onClick={cancel}>
              {w.cancel}
            </Button>
          </span>
        </div>
      )}
    </Sheet>
  );
}
