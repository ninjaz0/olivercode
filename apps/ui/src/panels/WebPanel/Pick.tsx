import type { AppClient, BrowserElement, PreviewState } from "@olivercode/contracts";
import { useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, IconButton } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import type { WebPanelProps } from "../WebPanel.tsx";
import { webAddress } from "./address.ts";
import { t } from "./text.ts";

export type Frame = Awaited<ReturnType<AppClient["shell"]["previewFreeze"]>>;
type Rect = BrowserElement["box"];
type Props = {
  page: PreviewState;
  frame: Frame;
  root: string;
  close: () => void;
  attach: NonNullable<WebPanelProps["onAttach"]>;
  style: (element: BrowserElement) => void;
};
export function region(rect: Rect, frame: { width: number; height: number }) {
  return {
    left: `${(rect.x / frame.width) * 100}%`,
    top: `${(rect.y / frame.height) * 100}%`,
    width: `${(rect.width / frame.width) * 100}%`,
    height: `${(rect.height / frame.height) * 100}%`,
  };
}
export function crop(img: HTMLImageElement, rect: Rect, frame: Frame) {
  const dx = img.naturalWidth / frame.width,
    dy = img.naturalHeight / frame.height;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(rect.width * dx));
  canvas.height = Math.max(1, Math.ceil(rect.height * dy));
  canvas.getContext("2d")?.drawImage(img, -rect.x * dx, -rect.y * dy);
  return canvas.toDataURL().split(",")[1] ?? "";
}
// Only cite a literal, unique match in the corresponding local HTML document.
export async function locate(
  files: AppClient["files"],
  root: string,
  url: string,
  info: BrowserElement,
) {
  if (
    !webAddress(url, true) ||
    info.text.length < 4 ||
    info.text.length >= 200 ||
    !/^\w+$/.test(info.role)
  )
    return;
  const pathname = new URL(url).pathname;
  const path = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  if (!/^[\p{L}\d._/-]+\.html?$/iu.test(path) || path.includes("..")) return;
  const data = await files.read({ projectDir: root, path });
  if (data.kind !== "text" || data.truncated) return;
  const match = `>${info.text}</${info.role}>`;
  const index = data.text.indexOf(match);
  if (index < 0 || index !== data.text.lastIndexOf(match)) return;
  return `${path}:${data.text.slice(0, index).split("\n").length}`;
}
export function Pick({ frame, page, attach, close, root, style }: Props) {
  const { files } = useClient();
  const img = useRef<HTMLImageElement>(null);
  const [target, pick] = useState<BrowserElement>();
  const [saving, save] = useState(false);
  const [hover, show] = useState<BrowserElement>();
  const chosen = hover ?? target;
  const [error, fail] = useState(false);
  const start = useRef<{ x: number; y: number }>(undefined);
  function position(e: React.PointerEvent) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * frame.width,
      y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)) * frame.height,
    };
  }
  function hit(e: React.PointerEvent): BrowserElement {
    const { x, y } = position(e),
      from = start.current;
    const item = frame.elements.find(
      ({ box: b }) => x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height,
    );
    if (from && Math.abs(x - from.x) > 4 && Math.abs(y - from.y) > 4) {
      const box = {
        x: Math.min(x, from.x),
        y: Math.min(y, from.y),
        width: Math.abs(x - from.x),
        height: Math.abs(y - from.y),
      };
      return { name: t.area, role: "", ref: "", text: "", box };
    }
    return (
      item ?? {
        name: t.area,
        role: "",
        ref: "",
        text: "",
        box: {
          x: Math.max(0, x - 40),
          y: Math.max(0, y - 25),
          width: Math.min(80, frame.width - x + Math.min(40, x)),
          height: Math.min(50, frame.height - y + Math.min(25, y)),
        },
      }
    );
  }
  async function send() {
    if (!target || !img.current || saving) return;
    save(true);
    try {
      const data = crop(img.current, target.box, frame);
      const match =
        page.identity === "task"
          ? await locate(files, root, page.url, target).catch(() => undefined)
          : undefined;
      if (!img.current?.isConnected) return;
      const text = [
        t.untrusted,
        `${t.label} · ${target.role} ${target.name}`,
        `${t.description} · ${target.text}`,
        `${t.location} · ${Object.values(target.box).map(Math.round).join(", ")}`,
        match && `${t.source} · ${match}`,
      ]
        .filter(Boolean)
        .join("\n");
      if (
        (await attach(
          { type: "image", data, mimeType: "image/png" },
          page.identity === "task" ? { label: target.name || t.area, text } : undefined,
        )) !== false
      )
        close();
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  }
  return (
    <Sheet width={860} label={t.pick} className="web-editor" onClose={close}>
      <div className="f">
        <b>{t.pickHelp}</b>
        <span className="sp" />
        <IconButton icon="x" label={t.cancel} onClick={close} />
      </div>
      <div
        className="web-frame"
        onPointerMove={(e) => show(hit(e))}
        onPointerLeave={() => show(undefined)}
        onPointerDown={(e) => {
          start.current = position(e);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={(e) => {
          pick(hit(e));
          show(undefined);
          start.current = undefined;
        }}
      >
        <img
          ref={img}
          alt={t.preview}
          src={`data:image/png;base64,${frame.data}`}
          draggable={false}
        />
        {chosen && <span style={region(chosen.box, frame)} />}
      </div>
      <div className="f">
        <select
          aria-label={t.pickHelp}
          value={target?.ref ?? ""}
          onChange={(e) => pick(frame.elements.find((el) => el.ref === e.target.value))}
        >
          <option value="">{t.area}</option>
          {frame.elements.map((el) => (
            <option key={el.ref} value={el.ref}>
              {el.role} · {el.name}
            </option>
          ))}
        </select>
        {error && <span role="alert">{t.shotError}</span>}
        <span className="sp" />
        {target?.ref && <Button onClick={() => style(target)}>{t.change}</Button>}
        <Button kind="primary" disabled={!target || saving} onClick={() => void send()}>
          {t.addShot}
        </Button>
      </div>
    </Sheet>
  );
}
