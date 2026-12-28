import { useId, useRef, useState } from "react";
import { useSettings } from "../../../app/settings.tsx";
import { Button, Icon } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { Catalog } from "./Catalog.tsx";
import { Avatar, ErrorLine, Loading } from "./controls.tsx";
import { ProgramForm } from "./ProgramForm.tsx";
import { copy } from "./text.ts";
import { useSetup, type View } from "./useSetup.ts";

export function AddDialog({
  view,
  onClose,
  select,
}: {
  view: View;
  onClose: () => void;
  select?: (id: string) => void;
}) {
  const formId = useId();
  const [pending, setPending] = useState("");
  const close = () => {
    if (!pending) onClose();
  };
  const { settings } = useSettings();
  const [custom, setCustom] = useState<boolean | undefined>(
    settings.aiInstallSource === "local" ? true : undefined,
  );
  const form = useRef<HTMLDivElement>(null);
  const [browsing, setBrowsing] = useState(settings.aiInstallSource === "registry");
  const choose = select
    ? (id: string) => {
        onClose();
        select(id);
      }
    : undefined;
  if (browsing)
    return (
      <Sheet label={copy.more} width={500} onClose={close} className="ai-sheet">
        <Catalog view={view} back={() => setBrowsing(false)} select={choose} />
        <div className="bs">
          <Button size="lg" kind="primary" onClick={close}>
            {copy.done}
          </Button>
        </div>
      </Sheet>
    );
  return (
    <Sheet label={copy.addAi} width={460} onClose={close} className="ai-sheet ai-add">
      <h3>{copy.addAi}</h3>
      <div className="ai-rows">
        {view.loading && !view.agents && <Loading>{copy.loading}</Loading>}
        <ErrorLine message={view.loadError} retry={() => void view.load(true)} />
        {view.agents && <Catalog view={view} select={choose} />}
        <div className="sep" />
        <button className="pk" type="button" disabled={!!pending} onClick={() => setBrowsing(true)}>
          <Avatar icon="search" />
          <b>{copy.more}</b>
          <span className="sp" />
          <span className="k3">
            <Icon name="cr" size="s" />
          </span>
        </button>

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
