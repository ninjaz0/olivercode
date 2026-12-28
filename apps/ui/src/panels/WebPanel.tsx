import type { Attachment, PreviewState, Task } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Empty, IconButton, Segmented, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { hasLayer, useToast } from "../kit/overlay.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useTerminals } from "./TerminalPanel/sessions.ts";
import { previewAddress, webAddress } from "./WebPanel/address.ts";
import { Preview, Sample } from "./WebPanel/Preview.tsx";
import { t } from "./WebPanel/text.ts";
import "./WebPanel/style.css";

export { webAddress };

export interface WebPanelProps {
  task: Task;
  path?: string;
  onAttach?: (attachment: Attachment) => void | Promise<void>;
}
export function WebPanel(props: WebPanelProps) {
  return (
    <Web key={JSON.stringify([props.task.taskId, props.task.workDir, props.path])} {...props} />
  );
}
const drafts = new Map<string, string>();
function Web({ task, path, onAttach }: WebPanelProps) {
  const { shell } = useClient();
  const keys = useKeys();
  const address = useRef<HTMLInputElement>(null);
  const { sessions, error, reload } = useTerminals(task);
  const toast = useToast();
  const [input, setInput] = useState(drafts.get(task.taskId));
  const [page, setPage] = useState(path ? webAddress(path) : undefined);
  const [device, setDevice] = useState<"pc" | "phone">("pc");
  const [state, setState] = useState<PreviewState>();
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const report = useCallback((state: PreviewState | undefined) => setState(state), []);
  const automatic = previewAddress(sessions);
  const url = page ?? automatic;
  const current = url ? (state ? webAddress(state.url) : url) : undefined;
  const display =
    current?.replace(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/$/i, "$1$2") ?? "";
  const mock = !window.olivercode;
  function edit(value?: string) {
    setInvalid(false);
    setInput(value);
    if (value === undefined) drafts.delete(task.taskId);
    else drafts.set(task.taskId, value);
  }
  function navigate() {
    const value = webAddress(input ?? current ?? "");
    if (!value) {
      setInvalid(true);
      return;
    }
    edit();
    setState(undefined);
    setPage(value);
    setVersion((v) => v + 1);
  }
  async function act(action: "back" | "forward" | "stop" | "reload" | "shot" | "open") {
    if (!url || busy) return;
    if (mock) {
      if (action === "reload") setVersion((v) => v + 1);
      else toast(t.mockOnly);
      return;
    }
    setBusy(true);
    try {
      if (action === "open" && current) await shell.openUrl({ url: current });
      else if (action === "shot" && state && onAttach) {
        const { data } = await shell.previewShot({ previewId: state.previewId });
        await onAttach({ type: "image", mimeType: "image/png", data });
        toast(t.shotDone);
      } else if (state && action !== "shot" && action !== "open") {
        await shell.previewAct({ previewId: state.previewId, action });
      } else setVersion((v) => v + 1);
    } catch {
      toast(action === "shot" ? t.shotError : action === "open" ? t.openError : t.failed);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        hasLayer() ||
        e.defaultPrevented ||
        busy ||
        (e.target instanceof Element && e.target.closest(".xterm"))
      )
        return;
      if (keys.match(e, "webAddress")) {
        address.current?.focus();
        address.current?.select();
      } else if (keys.match(e, "webReload") && url) void act("reload");
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  return (
    <div className="web-panel">
      <div className="tl">
        {state?.canGoBack && (
          <IconButton
            size="sm"
            icon="cl"
            label={t.back}
            disabled={busy}
            onClick={() => void act("back")}
          />
        )}
        {state?.canGoForward && (
          <IconButton
            size="sm"
            icon="cr"
            label={t.forward}
            disabled={busy}
            onClick={() => void act("forward")}
          />
        )}
        {url && (
          <IconButton
            size="sm"
            icon={state?.loading ? "stop" : "reload"}
            label={state?.loading ? t.stop : t.refresh}
            disabled={busy}
            onClick={() => void act(state?.loading ? "stop" : "reload")}
          />
        )}
        <div className="addr m t12">
          {busy || state?.loading ? (
            <Spinner />
          ) : (
            current && !state?.error && <span className="live" />
          )}
          <input
            ref={address}
            aria-label={t.address}
            aria-invalid={invalid}
            placeholder={t.placeholder}
            title={current}
            value={input ?? display}
            spellCheck={false}
            onFocus={(e) => {
              if (input === undefined) e.currentTarget.select();
            }}
            onBlur={() => {
              if (input === display) edit();
            }}
            onChange={(e) => edit(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                navigate();
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                edit();
                e.currentTarget.blur();
              }
            }}
          />
        </div>
        {url && (
          <>
            <Segmented
              size="sm"
              label={t.size}
              value={device}
              onChange={setDevice}
              options={[
                { value: "pc", label: t.pc },
                { value: "phone", label: t.phone },
              ]}
            />
            {onAttach && (
              <IconButton
                icon="img"
                label={t.shot}
                size="sm"
                disabled={busy || (!mock && (!state || !!state.error || state.loading))}
                onClick={() => void act("shot")}
              />
            )}
            <IconButton
              icon="ext"
              label={t.browser}
              size="sm"
              disabled={busy || !current}
              onClick={() => void act("open")}
            />
          </>
        )}
      </div>
      {invalid && (
        <span role="alert" className="rd">
          {t.invalid}
        </span>
      )}
      {url ? (
        <div className={cx("pb web-page", device === "phone" && "phone")}>
          {mock ? (
            <Sample key={version} booking={task.taskId === "form"} />
          ) : (
            <Preview
              key={`${url}/${version}`}
              url={url}
              report={report}
              retry={() => setVersion((v) => v + 1)}
            />
          )}
        </div>
      ) : error ? (
        <Empty>
          {t.terminal}
          <Button size="sm" onClick={reload}>
            {t.retry}
          </Button>
        </Empty>
      ) : sessions ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      )}
    </div>
  );
}
