import type { AppClient } from "@olivercode/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { currentRoute } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { attachment, type Part } from "../composer/draft.ts";
import { Button, Icon, Spinner } from "../kit/basic.tsx";
import { hasLayer, Sheet } from "../kit/overlay.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { playerFor } from "../theme/sound.ts";
import { doubleTap, encode, oneFrame } from "./frame.ts";
import { shot as t } from "./text.ts";
import "./style.css";

type Windows = Awaited<ReturnType<AppClient["shell"]["captureList"]>>["windows"];
type Point = { x: number; y: number };

function Redact({ data, apply }: { data: string; apply: (data: string) => void }) {
  const image = useRef<HTMLImageElement>(null);
  const [start, setStart] = useState<Point>();
  const [cursor, setCursor] = useState<Point>();
  const at = (event: React.PointerEvent) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  };
  function applyMask(end: Point) {
    setStart(undefined);
    setCursor(undefined);
    const img = image.current;
    if (!start || !img?.naturalWidth || start.x === end.x || start.y === end.y) return;
    const canvas = document.createElement("canvas");
    const w = img.naturalWidth,
      h = img.naturalHeight;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const x = Math.floor(Math.min(start.x, end.x) * w);
    const y = Math.floor(Math.min(start.y, end.y) * h);
    // A new canvas starts with an opaque black fill. Round outwards at every scale.
    ctx.fillRect(
      x,
      y,
      Math.ceil(Math.max(start.x, end.x) * w) - x,
      Math.ceil(Math.max(start.y, end.y) * h) - y,
    );
    apply(encode(canvas));
  }
  return (
    <button
      type="button"
      className="oc-mask"
      aria-label={t.drag}
      title={t.drag}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setStart(at(e));
        setCursor(at(e));
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) setCursor(at(e));
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) applyMask(at(e));
      }}
      onPointerCancel={() => {
        setStart(undefined);
        setCursor(undefined);
      }}
      onKeyDown={(e) => {
        const pt = cursor ?? { x: 0.5, y: 0.5 };
        const delta = e.shiftKey ? 0.1 : 0.01;
        if (e.key.startsWith("Arrow")) {
          const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
          const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
          setCursor({
            x: Math.min(1, Math.max(0, pt.x + delta * dx)),
            y: Math.min(1, Math.max(0, pt.y + delta * dy)),
          });
        } else if (e.key === " ") {
          setStart(pt);
          setCursor(pt);
        } else if (e.key === "Enter" && start) applyMask(pt);
        else return;
        e.preventDefault();
      }}
    >
      <img ref={image} draggable={false} src={`data:image/png;base64,${data}`} alt={t.group} />
      {cursor && (
        <i
          style={{
            left: `${Math.min(start?.x ?? cursor.x, cursor.x) * 100}%`,
            top: `${Math.min(start?.y ?? cursor.y, cursor.y) * 100}%`,
            width: `${Math.abs((start?.x ?? cursor.x) - cursor.x) * 100}%`,
            height: `${Math.abs((start?.y ?? cursor.y) - cursor.y) * 100}%`,
          }}
        />
      )}
    </button>
  );
}

export function Capture({
  disabled,
  attach,
  taskId,
}: {
  disabled: boolean;
  attach: (...parts: Part[]) => void;
  taskId?: string;
}) {
  const client = useClient();
  const { shell } = client;
  const keys = useKeys();
  const {
    settings: { capture: prefs, motion, sounds },
  } = useSettings();
  const session = useRef<
    | { requestId: string; abort: AbortController; route: ReturnType<typeof currentRoute> }
    | undefined
  >(undefined);
  const [open, show] = useState(false);
  const [windows, list] = useState<Windows>();
  const [image, setImage] = useState("");
  const [note, edit] = useState("");
  const [masked, mask] = useState(false);
  const [reading, read] = useState(false);
  const [error, fail] = useState("");
  const [keyboard, byKey] = useState(false);
  const release = useCallback(() => {
    const current = session.current;
    if (!current) return;
    session.current = undefined;
    current.abort.abort();
    void shell.captureCancel({ requestId: current.requestId }).catch(() => {});
  }, [shell]);
  function close() {
    release();
    show(false);
    setImage("");
    list(undefined);
    edit("");
    mask(false);
    read(false);
    fail("");
  }
  useLayoutEffect(() => release, [release]);
  async function load(id?: string, key = false) {
    if (!id && (session.current || disabled)) return;
    if (!id) {
      session.current = {
        requestId: crypto.randomUUID(),
        abort: new AbortController(),
        route: currentRoute(),
      };
      byKey(key);
      show(true);
    }
    const job = session.current;
    if (!job) return;
    list(undefined);
    const { requestId, abort } = job;
    const timer = window.setTimeout(
      () => {
        if (session.current === job) {
          release();
          fail(t.errors.capture_timeout ?? t.failed);
        }
      },
      id ? 15000 : 120000,
    );
    try {
      let data: string;
      if (id) {
        const choice = await shell.captureChoose({ requestId, id });
        if (session.current !== job) return;
        data = choice.image ?? (await oneFrame(abort.signal));
      } else {
        const result = await shell.captureList({ requestId });
        if (session.current !== job) return;
        if (!result.image) {
          list(result.windows);
          return;
        }
        data = result.image;
      }
      if (session.current !== job) return;
      window.clearTimeout(timer);
      if (currentRoute() !== job.route) return close();
      setImage(data);
      if (prefs.sound)
        void playerFor(client)
          .preview(prefs.tone, sounds?.volume ?? 65)
          .catch(() => {});
      if (prefs.includeText) {
        read(true);
        const result = await shell.captureText({ requestId, image: data }).catch(() => undefined);
        if (session.current !== job) return;
        read(false);
        if (result?.text) edit(result.text);
        else fail(t.noText);
      }
    } catch (err) {
      if (session.current !== job) return;
      release();
      const code = err instanceof Error ? err.message : "";
      if (code.includes("capture_cancelled")) return close();
      fail(Object.entries(t.errors).find(([k]) => code.includes(k))?.[1] ?? t.failed);
    } finally {
      window.clearTimeout(timer);
    }
  }
  const openPicker = useRef(load);
  openPicker.current = load;
  useEffect(() => {
    const tap = doubleTap(prefs.twice);
    function key(e: KeyboardEvent) {
      const route = currentRoute();
      const active = route.page === "task" ? route.taskId === taskId : !taskId;
      if (
        !active ||
        hasLayer() ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        disabled ||
        (e.target instanceof HTMLElement &&
          e.target.closest("input,select,[contenteditable],.oc-detail"))
      )
        return tap.reset();
      if (
        (prefs.twice !== "off" && tap.press(e)) ||
        (e.type === "keydown" && keys.match(e, "capture"))
      ) {
        e.preventDefault();
        void openPicker.current(undefined, true);
      }
    }
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", tap.reset);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", tap.reset);
    };
  }, [prefs.twice, keys, disabled, taskId]);
  const motionOn = !keyboard && motion !== "off";
  return (
    <>
      <button
        type="button"
        className="pl"
        disabled={disabled}
        title={[t.label, ...keys.keys("capture")].join(" ")}
        aria-label={t.label}
        onClick={(e) => void load(undefined, !e.detail)}
      >
        <Icon name="pc" />
      </button>
      {open && (
        <Sheet
          width={image ? 780 : 456}
          label={image ? t.preview : t.choose}
          onClose={close}
          className="oc-capture"
        >
          <div className="f">
            <b>{image ? t.preview : t.choose}</b>
            <span className="sp" />
            {image && <span className="k2 t12">{masked ? t.masked : t.mask}</span>}
          </div>
          {image ? (
            <>
              <div
                className="oc-frame"
                data-flash={motionOn && prefs.flash}
                data-animate={motionOn && prefs.animate}
              >
                <Redact
                  data={image}
                  apply={(data) => {
                    release();
                    read(false);
                    edit("");
                    fail("");
                    mask(true);
                    setImage(data);
                  }}
                />
              </div>
              {prefs.includeText &&
                !masked &&
                (reading ? (
                  <span className="t12 k2">{t.reading}</span>
                ) : (
                  <textarea
                    aria-label={t.recognized}
                    placeholder={t.recognized}
                    rows={3}
                    maxLength={16000}
                    value={note}
                    onChange={(e) => edit(e.currentTarget.value)}
                  />
                ))}
            </>
          ) : windows ? (
            <div className="oc-window-list">
              {!windows.length && <span className="k2">{t.empty}</span>}
              {windows.map(({ id, title }) => (
                <button key={id} type="button" className="f" onClick={() => void load(id)}>
                  <Icon name="win" />
                  <span className="el">{title || t.unnamed}</span>
                </button>
              ))}
            </div>
          ) : (
            !error && (
              <div className="f k2">
                <Spinner />
                {t.waiting}
              </div>
            )
          )}
          {error && (
            <span role="alert" className="k2">
              {error}
            </span>
          )}
          <div className="f">
            {(image || error || windows) && (
              <Button
                onClick={() => {
                  close();
                  void load();
                }}
              >
                {t.redo}
              </Button>
            )}
            <span className="sp" />
            <Button onClick={close}>{t.cancel}</Button>
            {image && (
              <Button
                kind="primary"
                disabled={disabled}
                onClick={() => {
                  const parts = [
                    attachment({ type: "image", mimeType: "image/png", data: image }, t.picture),
                  ];
                  if (prefs.includeText && !masked && note.trim())
                    parts.push({
                      id: crypto.randomUUID(),
                      label: t.recognized,
                      reference: `${t.recognized}\n${note.trim()}`,
                    });
                  close();
                  attach(...parts);
                }}
              >
                {t.add}
              </Button>
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
