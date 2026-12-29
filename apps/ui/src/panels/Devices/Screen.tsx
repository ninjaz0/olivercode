import type { Attachment, DeviceAction, DeviceFrame, DeviceSession } from "@olivercode/contracts";
import { type PointerEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../../kit/overlay.tsx";
import { d, errorText } from "./text.ts";

type Props = {
  session: DeviceSession;
  onAttach: (file: Attachment) => false | undefined;
  onReady: () => void;
  onReconnect: () => void;
  refresh: () => void;
};
const keys = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Enter: "enter",
  Backspace: "delete",
} as const;
function point(e: PointerEvent<HTMLButtonElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  const unit = (n: number) => Math.max(0, Math.min(1, n));
  return {
    x: unit((e.clientX - rect.left) / rect.width),
    y: unit((e.clientY - rect.top) / rect.height),
  };
}
export function Screen({ session, onAttach, onReady, onReconnect, refresh }: Props) {
  const { shell } = useClient();
  const { taskId, sessionId, device } = session;
  const ticket = { taskId, sessionId };
  const toast = useToast();
  const [frame, draw] = useState<DeviceFrame>();
  const [problem, fail] = useState<string>();
  const [menu, setMenu] = useState<Anchor>();
  const [busy, wait] = useState(false);
  const [dark, theme] = useState(false);
  const [large, font] = useState(false);
  const [folded, fold] = useState(false);
  const [rotation, turn] = useState(0);
  const [text, edit] = useState("");
  const [form, show] = useState<"input" | "location" | "permission" | "notify" | "paste">();
  const [output, read] = useState<{ title: string; text: string }>();
  const down = useRef<
    { x: number; y: number; at: number; width: number; height: number } | undefined
  >(undefined);
  const ready = useEffectEvent(onReady);
  const has = (name: DeviceAction["action"]) => device.features.includes(name);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let errors = 0,
      first = true;
    async function next() {
      if (!live) return;
      if (document.hidden) {
        timer = setTimeout(next, 1000);
        return;
      }
      try {
        const nextFrame = await shell.deviceFrame({ taskId, sessionId });
        if (!live) return;
        draw(nextFrame);
        errors = 0;
        if (first) {
          first = false;
          ready();
        }
      } catch (e) {
        if (!live) return;
        if (device.physical || ++errors >= 3) {
          fail(errorText(e, d.disconnected));
          return;
        }
      }
      timer = setTimeout(next, errors ? 700 : device.physical ? 450 : 180);
    }
    timer = setTimeout(next, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [shell, taskId, sessionId, device.physical]);
  async function act(operation: DeviceAction) {
    if (busy || problem) return;
    wait(true);
    setMenu(undefined);
    try {
      const result = await shell.deviceAct({ ...ticket, operation });
      switch (operation.action) {
        case "rotate":
          turn(operation.rotation);
          break;
        case "theme":
          theme(operation.dark);
          break;
        case "font":
          font(operation.large);
          break;
        case "fold":
          fold(operation.folded);
          break;
        case "input":
        case "paste":
          if (operation.action === "paste") toast(d.pasted);
          edit("");
          break;
        case "tree":
        case "logs":
          read({ title: d[operation.action], text: result.text || d.empty });
          break;
      }
      show(undefined);
    } catch (e) {
      toast(errorText(e));
    } finally {
      wait(false);
    }
  }
  if (problem)
    return (
      <Empty>
        {problem}
        <Button onClick={onReconnect}>{d.reconnect}</Button>
      </Empty>
    );
  if (!frame)
    return (
      <Empty>
        <Spinner />
        {device.state === "off" ? d.starting : d.waiting}
      </Empty>
    );
  const ratio = frame.width / frame.height;
  const tap = has("tap");
  return (
    <>
      {device.physical && (
        <div className="f t12 device-battery">
          <Icon name="phone" size="s" />
          {d.physical} · {frame.battery}% {!tap && d.view}
        </div>
      )}
      <div className="device-stage">
        <div className="device-holder">
          <div
            className="phn"
            style={{
              width: `min(100cqw - 52px, (100cqh - 2 * var(--rim)) * ${ratio} + 2 * var(--rim), ${ratio > 1 ? 540 : 264}px)`,
            }}
          >
            <button
              className="phs"
              style={{ aspectRatio: ratio }}
              type="button"
              aria-label={device.name}
              disabled={!tap}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                down.current = {
                  ...point(e),
                  at: e.timeStamp,
                  width: frame.width,
                  height: frame.height,
                };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerCancel={() => {
                down.current = undefined;
              }}
              onPointerUp={(e) => {
                const p = down.current;
                down.current = undefined;
                if (!p || !e.isPrimary || p.width !== frame.width || p.height !== frame.height)
                  return;
                const { x, y } = point(e);
                const ms = Math.min(5000, Math.max(50, Math.round(e.timeStamp - p.at)));
                if (has("swipe") && (Math.hypot(p.x - x, p.y - y) > 0.014 || ms > 500))
                  void act({ action: "swipe", x: p.x, y: p.y, toX: x, toY: y, ms });
                else void act({ action: "tap", x, y });
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
                if (Object.hasOwn(keys, e.key)) {
                  e.preventDefault();
                  void act({ action: "key", key: keys[e.key as keyof typeof keys] });
                } else if (e.key.length === 1) {
                  e.preventDefault();
                  edit(e.key);
                  show("input");
                }
              }}
            >
              <img src={`data:image/png;base64,${frame.png}`} draggable={false} alt={device.name} />
            </button>
          </div>
        </div>
        <div className="device-bar">
          {has("key") && (
            <>
              <IconButton
                icon="cl"
                label={d.back}
                onClick={() => void act({ action: "key", key: "back" })}
              />
              <IconButton
                icon="stop"
                label={d.home}
                onClick={() => void act({ action: "key", key: "home" })}
              />
            </>
          )}
          {has("rotate") && (
            <IconButton
              icon="reload"
              label={d.rotate}
              onClick={() => void act({ action: "rotate", rotation: (rotation + 1) % 4 })}
            />
          )}
          {has("theme") && (
            <IconButton
              icon="look"
              label={dark ? d.light : d.dark}
              aria-pressed={dark}
              onClick={() => void act({ action: "theme", dark: !dark })}
            />
          )}
          {has("simulator") && (
            <IconButton
              icon="ext"
              label={d.native}
              onClick={() => void act({ action: "simulator" })}
            />
          )}
          {has("paste") && <IconButton icon="key" label={d.paste} onClick={() => show("paste")} />}
          {has("notify") && (
            <IconButton icon="bell" label={d.notify} onClick={() => show("notify")} />
          )}
          {has("input") && <IconButton icon="key" label={d.type} onClick={() => show("input")} />}
          <IconButton
            icon="img"
            label={d.shot}
            onClick={() => {
              if (onAttach({ type: "image", mimeType: "image/png", data: frame.png }) !== false)
                toast(d.attached);
            }}
          />
          {has("location") && (
            <IconButton icon="goal" label={d.location} onClick={() => show("location")} />
          )}
          {has("font") && (
            <IconButton
              icon="list"
              label={large ? d.normal : d.large}
              aria-pressed={large}
              onClick={() => void act({ action: "font", large: !large })}
            />
          )}
          <IconButton
            icon="more"
            label={d.more}
            onClick={(e) => setMenu(anchorOf(e.currentTarget))}
          />
          {busy && <Spinner />}
        </div>
      </div>
      {menu && (
        <Popover
          label={d.more}
          anchor={menu}
          align="end"
          width={228}
          onClose={() => setMenu(undefined)}
        >
          {has("key") && (
            <button
              className="mi"
              type="button"
              onClick={() => void act({ action: "key", key: "recent" })}
            >
              <Icon name="c2" />
              {d.recent}
            </button>
          )}
          {has("fold") && (
            <button
              className="mi"
              type="button"
              onClick={() => void act({ action: "fold", folded: !folded })}
            >
              <Icon name="phone" />
              {folded ? d.unfold : d.fold}
            </button>
          )}
          {has("permission") && (
            <button
              className="mi"
              type="button"
              onClick={() => {
                setMenu(undefined);
                show("permission");
              }}
            >
              <Icon name="shield" />
              {d.permission}
            </button>
          )}
          {(["tree", "logs"] as const).map(
            (action) =>
              has(action) && (
                <button
                  className="mi"
                  type="button"
                  key={action}
                  onClick={() => void act({ action })}
                >
                  <Icon name={action === "tree" ? "eye" : "term"} />
                  {d[action]}
                </button>
              ),
          )}
          <button className="mi" type="button" onClick={refresh}>
            <Icon name="reload" />
            {d.retry}
          </button>
        </Popover>
      )}
      {output && (
        <Sheet label={output.title} width={600} onClose={() => read(undefined)}>
          <div className="ph">
            <b>{output.title}</b>
            <span className="sp" />
            <IconButton icon="x" label={d.cancel} onClick={() => read(undefined)} />
          </div>
          <pre className="device-output">{output.text}</pre>
        </Sheet>
      )}
      {form && (
        <Sheet label={d.title} width={380} onClose={() => show(undefined)}>
          <form
            className="device-form"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              if (form === "input" || form === "paste") void act({ action: form, text });
              if (form === "location")
                void act({
                  action: form,
                  latitude: Number(data.get("lat")),
                  longitude: Number(data.get("lng")),
                });
              if (form === "notify")
                void act({
                  action: form,
                  app: String(data.get("app")),
                  body: String(data.get("body")),
                });
              if (form === "permission")
                void act({
                  action: form,
                  app: String(data.get("app")),
                  permission: data.get("permission") as "camera" | "microphone" | "location",
                  grant: data.get("grant") === "yes",
                });
            }}
          >
            {(form === "input" || form === "paste") && (
              <>
                <b>{form === "paste" ? d.paste : d.type}</b>
                <input
                  aria-label={d.type}
                  placeholder={d.keyboard}
                  value={text}
                  onChange={(e) => edit(e.target.value)}
                  required
                  maxLength={2048}
                />
              </>
            )}
            {form === "location" && (
              <>
                <b>{d.location}</b>
                <label>
                  {d.lat}
                  <input name="lat" type="number" step="any" min={-90} max={90} required />
                </label>
                <label>
                  {d.lng}
                  <input name="lng" type="number" step="any" min={-180} max={180} required />
                </label>
              </>
            )}
            {form === "notify" && (
              <>
                <b>{d.notify}</b>
                <input name="app" aria-label={d.app} placeholder={d.app} required />
                <input
                  name="body"
                  aria-label={d.body}
                  placeholder={d.body}
                  maxLength={1000}
                  required
                />
              </>
            )}
            {form === "permission" && (
              <>
                <b>{d.permission}</b>
                <input name="app" aria-label={d.app} placeholder={d.app} required />
                <select name="permission" aria-label={d.permission}>
                  <option value="camera">{d.camera}</option>
                  <option value="microphone">{d.microphone}</option>
                  <option value="location">{d.gps}</option>
                </select>
                <select name="grant" aria-label={d.apply}>
                  <option value="yes">{d.grant}</option>
                  <option value="no">{d.revoke}</option>
                </select>
              </>
            )}
            <div className="bs">
              <Button onClick={() => show(undefined)}>{d.cancel}</Button>
              <Button type="submit" disabled={busy} kind="primary">
                {form === "input" ? d.send : d.apply}
              </Button>
            </div>
          </form>
        </Sheet>
      )}
    </>
  );
}
