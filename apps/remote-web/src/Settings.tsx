import { useEffect, useState } from "react";
import { Button, Icon, Meter, Segmented, Toggle } from "../../ui/src/kit/basic.tsx";
import { phone, usePhone } from "./phone.ts";
import { capabilities, pushSubscription, remoteUUID, unsubscribe } from "./platform.ts";
import type { Reply } from "./session.ts";
import { scopes, words as w } from "./text.ts";

export function Usage() {
  const { cache } = usePhone();
  return (
    <>
      <header className="toolbar">
        <h1>{w.usage}</h1>
      </header>
      <div className="scroll preferences">
        {cache?.meters?.map(({ id, agentId, label, usedPercent, resetsAt }) => (
          <div className="usage" key={id}>
            <div className="toolbar">
              <b>
                {agentId} · {label}
              </b>
              {w.used} {Math.round(usedPercent)}%
            </div>
            <Meter percent={Math.max(0, Math.min(100, usedPercent))} width={240} />
            {resetsAt && <small>{new Date(resetsAt).toLocaleString("zh-CN")}</small>}
          </div>
        ))}
        {cache?.last && (
          <p className="last">
            {w.last} {new Date(cache.last).toLocaleString("zh-CN")}
          </p>
        )}
      </div>
    </>
  );
}
function Reminders() {
  const { online, busy, pending } = usePhone();
  const [state, change] = useState<Reply<"notice">>();
  const [asking, wait] = useState(false);
  const [problem, error] = useState("");
  const ios = capabilities.ios && capabilities.worker && !capabilities.standalone;
  const can = capabilities.push && !ios && phone.has("notice") && phone.has("subscription");
  useEffect(() => {
    if (!can || !online || pending) return;
    let live = true;
    void phone.query({ type: "notice" }).then(
      (r) => {
        if (live && r.type === "notice") change(r);
      },
      () => {
        if (live) error(w.pushFail);
      },
    );
    return () => {
      live = false;
    };
  }, [online, can, pending]);
  async function toggle(on: boolean) {
    if (asking || !state || busy || pending || !online) return;
    wait(true);
    error("");
    try {
      const subscription = on ? await pushSubscription(state.publicKey) : null;
      if (on && !subscription) {
        error(w.denied);
        return;
      }
      await phone.write({
        type: "subscription",
        subscription: subscription ?? null,
        commandId: remoteUUID(),
      });
      if (!on) await unsubscribe();
      const next = await phone.query({ type: "notice" });
      if (next.type === "notice") change(next);
    } catch {
      error(w.pushFail);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      {ios ? (
        <section>
          <b>{w.push}</b>
          <p>{w.ios}</p>
        </section>
      ) : !can ? (
        <p>{w.noPush}</p>
      ) : (
        <section>
          <div className="toolbar">
            <b>{w.push}</b>
            {state && (
              <Toggle label={w.push} checked={state.enabled} onChange={(on) => void toggle(on)} />
            )}
          </div>
          <small>{w.pushHelp}</small>
          {problem && <p role="alert">{problem}</p>}
        </section>
      )}
      <details>
        <summary>{w.group}</summary>
        <p>{w.botHelp}</p>
      </details>
      {capabilities.worker && !capabilities.standalone && !ios && (
        <details>
          <summary>{w.addHome}</summary>
          <p>{w.install}</p>
        </details>
      )}
    </>
  );
}
export function Settings({
  theme,
  choose,
  cover,
}: {
  theme: string;
  choose: (t: string) => void;
  cover: () => void;
}) {
  const { cache } = usePhone();
  return (
    <>
      <header className="toolbar">
        <h1>{w.settings}</h1>
      </header>
      <div className="scroll preferences">
        <section>
          <b>
            <Icon name="pc" /> {cache?.host.name}
          </b>
          <small>{cache?.grant.permissions.map((p) => scopes[p]).join(" · ")}</small>
        </section>
        <Reminders />
        <section>
          <Segmented
            label={w.theme}
            wide
            value={theme}
            onChange={choose}
            options={[
              { label: w.auto, value: "auto" },
              { label: w.light, value: "light" },
              { label: w.dark, value: "dark" },
            ]}
          />
        </section>
        <Button onClick={cover}>
          <Icon name="eye" />
          {w.locked}
        </Button>
        <Button className="logout" onClick={() => void phone.logout()}>
          {w.logout}
        </Button>
      </div>
    </>
  );
}
