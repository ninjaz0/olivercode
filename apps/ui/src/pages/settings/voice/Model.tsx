import type { SpeechModel } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { errorCode } from "../../../composer/text.ts";
import type { useSpeechModel } from "../../../composer/VoiceModel.ts";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { Confirm } from "../Confirm.tsx";
import { bytes } from "../catalog.ts";
import { shared } from "../text.ts";
import { details, voiceText as w } from "./text.ts";

function Sources({ model }: { model: SpeechModel }) {
  const { shell } = useClient();
  const toast = useToast();
  function link(label: string, url: string) {
    return window.olivercode ? (
      <button
        type="button"
        className="bl"
        onClick={() => void shell.openUrl({ url }).catch(() => toast(w.openFailed))}
      >
        {label}
      </button>
    ) : (
      <a className="bl" href={url} target="_blank" rel="noreferrer">
        {label}
      </a>
    );
  }
  return (
    <small className="voice-sources">
      <span>{model.provider === "local" ? w.savedLocal : w[model.provider ?? "modelscope"]}</span>
      {model.author && <span>{model.author}</span>}
      {model.original && link(w.source, model.original)}
      {link(model.converter ?? details.link, model.source)}
      {link(`${model.license.name} ${w.terms}`, model.license.url)}
      {model.vad && (
        <>
          {link(model.vad.name, model.vad.source)}
          {link(details.mit, model.vad.license)}
        </>
      )}
    </small>
  );
}

export function Model({ model, retry }: ReturnType<typeof useSpeechModel>) {
  const { speech } = useClient();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run(
    action: "download" | "cancelDownload" | "removeModel" | "importModel" | "preload" | "unload",
  ) {
    if (busy) return;
    setBusy(true);
    try {
      await speech[action]({ model: model?.id });
      if (action === "preload" || action === "unload" || action === "importModel") await retry();
      setRemoving(false);
    } catch (error) {
      if (errorCode(error) !== "cancelled")
        toast(
          errorCode(error) === "speech_busy"
            ? w.busy
            : action === "importModel"
              ? w.importFailed
              : w.failed,
        );
      await retry();
    } finally {
      setBusy(false);
    }
  }
  if (!model || model.state === "unsupported")
    return (
      <div className="sr">
        {w.model}
        <span className="v" role="status">
          {model === undefined ? (
            <>
              <Spinner />
              {w.check}
            </>
          ) : model === null ? (
            <>
              {w.statusFailed}
              <Button size="sm" onClick={retry}>
                {shared.retry}
              </Button>
            </>
          ) : (
            w.unable
          )}
        </span>
      </div>
    );
  const ready = model.state === "ready",
    downloading = model.state === "downloading",
    received = model.received ?? 0;
  return (
    <div className="sr voice-model">
      <div className="f">
        {model.id === "melo" ? w.speaker : w.model}
        <span className="v">
          <span className="k2">
            {model.name}，
            {downloading || (!ready && received > 0)
              ? details.downloadProgress(bytes(received), bytes(model.bytes))
              : bytes(model.bytes)}
          </span>
          {busy && <Spinner />}
          {downloading ? (
            <Button size="sm" disabled={busy} onClick={() => void run("cancelDownload")}>
              {w.cancel}
            </Button>
          ) : (
            <>
              {ready && <span className="k2">{w.ready}</span>}
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(ready ? (model.loaded ? "unload" : "preload") : "importModel")
                }
              >
                {ready ? (model.loaded ? w.unload : w.load) : w.import}
              </Button>
              {!ready && (
                <Button size="sm" disabled={busy} onClick={() => void run("download")}>
                  {model.state === "broken" ? w.repair : received ? w.resume : w.download}
                </Button>
              )}
              {(ready || received > 0 || model.state === "broken") && (
                <Button size="sm" disabled={busy} onClick={() => setRemoving(true)}>
                  {w.remove}
                </Button>
              )}
            </>
          )}
        </span>
      </div>
      {downloading && <progress aria-label={w.downloading} value={received} max={model.bytes} />}
      {model.error && (
        <span role="status" className="rd">
          {w[model.error]}
        </span>
      )}
      <Sources model={model} />
      {removing && (
        <Confirm
          info={{
            title: model.id === "melo" ? w.removeReader : w.removeTitle,
            body: w.removeBody,
            confirm: w.remove,
            danger: true,
          }}
          busy={busy}
          onClose={() => setRemoving(false)}
          onConfirm={() => void run("removeModel")}
        />
      )}
    </div>
  );
}
