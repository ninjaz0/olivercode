import { useId, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Done, Icon } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { AccountButtons, Avatar, ErrorLine, iconOf, Loading } from "./controls.tsx";
import { ProgramForm } from "./ProgramForm.tsx";
import { copy } from "./text.ts";
import { useSetup, type View } from "./useSetup.ts";

export function AddDialog({ view, onClose }: { view: View; onClose: () => void }) {
  const { shell } = useClient();
  const formId = useId();
  const [pending, setPending] = useState("");
  const close = () => {
    if (!pending) onClose();
  };
  const [custom, setCustom] = useState<boolean>();
  const form = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  async function browse() {
    setError("");
    setPicking(true);
    try {
      await shell.openUrl({ url: "https://agentclientprotocol.com/get-started/registry" });
    } catch {
      setError(copy.failedRegistry);
    } finally {
      setPicking(false);
    }
  }
  return (
    <Sheet label={copy.addAi} width={460} onClose={close} className="ai-sheet">
      <h3>{copy.addAi}</h3>
      <div className="ai-rows">
        {view.loading && !view.agents && <Loading>{copy.loading}</Loading>}
        <ErrorLine message={view.loadError} retry={() => void view.load(true)} />
        {view.agents
          ?.filter((a) => a.agentId === "buddy" || a.agentId === "trae")
          .map((a) => (
            <div key={a.agentId}>
              <div className="pk">
                <Avatar icon={iconOf(a.agentId)} />
                <b>{a.name}</b>
                <span className="sp" />
                {a.state === "ready" && a.enabled && !view.installs.has(a.agentId) ? (
                  <span className="f gr ai-gap">
                    <Done />
                    {copy.ok}
                  </span>
                ) : (
                  <AccountButtons view={view} agent={a} />
                )}
              </div>
              <ErrorLine message={view.errors.get(a.agentId)} />
            </div>
          ))}
        <div className="sep" />
        <button className="pk" type="button" disabled={picking} onClick={() => void browse()}>
          <Avatar icon="search" />
          <b>{copy.more}</b>
          <span className="sp" />
          <span className="k3">
            <Icon name="cr" size="s" />
          </span>
        </button>
        <ErrorLine message={error} />
        <button
          className="pk"
          type="button"
          disabled={!!pending}
          aria-expanded={!!custom}
          onClick={() => {
            setCustom(!custom);
            if (!custom) requestAnimationFrame(() => form.current?.querySelector("input")?.focus());
          }}
        >
          <Avatar icon="term" />
          <b>{copy.byCommand}</b>
          <span className="sp" />
          <span className="k3">
            <Icon name={custom ? "cd" : "cr"} size="s" />
          </span>
        </button>
        <div hidden={!custom} ref={form}>
          {custom !== undefined && (
            <ProgramForm
              view={view}
              onSaved={onClose}
              formId={formId}
              pending={pending}
              setPending={setPending}
            />
          )}
        </div>
      </div>
      <div className="bs">
        {custom ? (
          <>
            <Button size="lg" disabled={!!pending} onClick={close}>
              {copy.cancel}
            </Button>
            <Button size="lg" type="submit" form={formId} kind="primary" disabled={!!pending}>
              {pending === copy.saving ? copy.saving : copy.add}
            </Button>
          </>
        ) : (
          <Button size="lg" kind="primary" onClick={close}>
            {copy.done}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
export function AddAiDialog({ onClose }: { onClose: () => void }) {
  const view = useSetup();
  return <AddDialog view={view} onClose={onClose} />;
}
export default AddAiDialog;
