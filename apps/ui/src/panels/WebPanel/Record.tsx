import type { AppClient, BrowserSettings, PreviewState } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, IconButton } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import type { WebPanelProps } from "../WebPanel.tsx";
import { t } from "./text.ts";

type Ticket = { previewId: string; clipId: string };
function url(data: string) {
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
}
function encode(chunk: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject();
    reader.readAsDataURL(chunk);
  });
}
// One frame in flight and at most two outstanding writes. Stop on back pressure.
async function record(
  shell: AppClient["shell"],
  ticket: Ticket,
  settings: BrowserSettings,
  signal: AbortSignal,
  color: string,
) {
  const mimeType = "video/webm;codecs=vp8";
  if (!MediaRecorder.isTypeSupported(mimeType)) throw new Error();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error();
  const first = await shell.previewFrame(ticket);
  async function decode(data: string) {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${data}`;
    await img.decode();
    return img;
  }
  const initial = await decode(first.data);
  canvas.width = initial.naturalWidth;
  canvas.height = initial.naturalHeight;
  const stream = canvas.captureStream(settings.fps);
  try {
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1100000 });
    let queue = Promise.resolve(),
      pending = 0,
      broken = false;
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.onerror = () => {
      broken = true;
    };
    recorder.ondataavailable = (e) => {
      const chunk = e.data;
      if (!chunk.size) return;
      if (++pending > 2) {
        broken = true;
        return;
      }
      queue = queue
        .then(async () => {
          await shell.previewRecordWrite({ ...ticket, data: await encode(chunk) });
          pending--;
        })
        .catch(() => {
          broken = true;
        });
    };
    let key = "",
      until = 0;
    const start = performance.now();
    recorder.start(750);
    ctx.drawImage(initial, 0, 0);
    try {
      while (!signal.aborted && !broken && performance.now() - start < 59000) {
        const at = performance.now();
        const next = await shell.previewFrame(ticket).catch(() => undefined);
        if (!next || signal.aborted) break;
        const img = await decode(next.data);
        if (signal.aborted) break;
        const w = canvas.width,
          h = canvas.height;
        const scale = Math.min(w / img.width, h / img.height);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, img.width * scale, img.height * scale);
        if (settings.clicks && next.click) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(
            next.click.x * img.width * scale,
            next.click.y * img.height * scale,
            14,
            0,
            Math.PI * 2,
          );
          ctx.stroke();
        }
        if (settings.keys && next.key) {
          key = next.key;
          until = at + 500;
        }
        if (at < until) {
          ctx.save();
          ctx.font = "600 18px sans-serif";
          const width = Math.min(w - 24, ctx.measureText(key).width + 24);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(12, h - 50, width, 36, 9);
          ctx.fill();
          ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg");
          ctx.fillText(key, 24, h - 26, width - 24);
          ctx.restore();
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, 1000 / settings.fps - (performance.now() - at))),
        );
      }
    } finally {
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      await queue;
    }
    if (broken) throw new Error();
    return url((await shell.previewRecordReview(ticket)).data);
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}
export function Record({
  page,
  settings,
  attach,
}: {
  page: PreviewState;
  settings: BrowserSettings;
  attach: NonNullable<WebPanelProps["onAttach"]>;
}) {
  const { shell } = useClient();
  const toast = useToast();
  type Recording = { controller: AbortController; ticket?: Ticket; url?: string };
  const session = useRef<Recording>(undefined);
  const [mode, set] = useState<"idle" | "record" | "stop" | "review">("idle");
  const [seconds, count] = useState(0);
  const button = useRef<HTMLSpanElement>(null);
  const { previewId } = page;
  const stop = () => {
    session.current?.controller.abort();
    set("stop");
  };
  async function start(keys = settings.keys) {
    if (session.current) return;
    const controller = new AbortController();
    const s: Recording = { controller };
    session.current = s;
    set("record");
    count(0);
    const timer = setInterval(() => count((n) => n + 1), 1000);
    try {
      const color = getComputedStyle(button.current ?? document.body).getPropertyValue("--blue");
      const { clipId } = await shell.previewRecordStart({ previewId, keys });
      s.ticket = { previewId, clipId };
      if (!session.current) throw new Error();
      s.url = await record(shell, s.ticket, { ...settings, keys }, controller.signal, color);
      if (session.current !== s) {
        URL.revokeObjectURL(s.url);
        return;
      }
      set("review");
    } catch {
      if (s.ticket) void shell.previewRecordFinish({ ...s.ticket, attach: false }).catch(() => {});
      if (session.current === s) {
        session.current = undefined;
        set("idle");
        toast(t.recordError);
      }
    } finally {
      clearInterval(timer);
    }
  }
  const begin = useRef(start);
  useEffect(() => {
    begin.current = start;
  });
  useEffect(
    () => () => {
      const s = session.current;
      session.current = undefined;
      s?.controller.abort();
      if (s?.url) URL.revokeObjectURL(s.url);
      if (s?.ticket) void shell.previewRecordFinish({ ...s.ticket, attach: false }).catch(() => {});
    },
    [shell],
  );
  useEffect(
    () =>
      shell.subscribe((e) => {
        if (
          e.type === "preview" &&
          e.state.previewId === previewId &&
          e.state.controller === "ai"
        ) {
          if (e.state.shortcut === "record") void begin.current(e.state.recordKeys);
          if (e.state.shortcut === "stopRecord" && session.current?.ticket)
            session.current.controller.abort();
        }
        if (
          e.type === "preview" &&
          e.state.previewId === previewId &&
          e.state.recording === false &&
          session.current?.ticket
        )
          session.current.controller.abort();
      }),
    [shell, previewId],
  );
  async function finish(keep: boolean) {
    const s = session.current;
    if (!s?.ticket || !s.url) return;
    set("stop");
    try {
      const result = await shell.previewRecordFinish({ ...s.ticket, attach: keep });
      if (
        session.current === s &&
        result.path &&
        (await attach({ type: "file", path: result.path })) !== false
      )
        toast(t.added);
    } catch {
      toast(t.recordError);
    } finally {
      URL.revokeObjectURL(s.url);
      session.current = undefined;
      set("idle");
    }
  }
  if (mode === "idle" && page.testing && page.controller !== "ai") return null;
  return (
    <>
      <span ref={button} className="f">
        <IconButton
          size="sm"
          disabled={mode === "stop" || page.loading}
          icon={mode === "idle" ? "rec" : "stop"}
          label={mode === "idle" ? t.record : t.stopRecord}
          aria-pressed={mode === "record"}
          onClick={() => (mode === "idle" ? void start() : stop())}
        />
        {mode === "record" && <span className="rd n t12">{seconds}s</span>}
      </span>
      {mode === "review" && session.current?.url && (
        <Sheet
          label={t.review}
          onClose={() => void finish(false)}
          width={740}
          className="web-editor"
        >
          <b>{t.review}</b>
          <video
            controls
            muted
            playsInline
            src={session.current.url}
            style={{ maxHeight: "60vh" }}
          />
          <div className="f">
            <Button onClick={() => void finish(false)}>{t.discard}</Button>
            <span className="sp" />
            <Button kind="primary" onClick={() => void finish(true)}>
              {t.addShot}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
