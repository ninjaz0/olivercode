import type { PreviewState } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Empty, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { t } from "./text.ts";

const page = t.mock;
export function Sample({ booking }: { booking: boolean }) {
  return (
    <div className="web">
      <header>
        {page.name}
        <span>
          {page.menu}　{booking ? page.booking : page.call}
        </span>
      </header>
      <div className="hero">
        <h1>{page.title}</h1>
        <p>{page.time}</p>
      </div>
      <div className="in2">
        <div className="cd">
          <h2>{page.menu}</h2>
          {page.items.map(([name, price]) => (
            <div className="pr" key={name}>
              <span>{name}</span>
              <b>{price}</b>
            </div>
          ))}
        </div>
        {booking ? (
          <div className="cd">
            <h2>{page.seat}</h2>
            {[
              [page.date, page.day],
              [page.people, page.number],
              [page.phone, ""],
            ].map(([key, value]) => (
              <div className="web-field" key={key}>
                {key}
                <i>{value}</i>
              </div>
            ))}
            <span className="go">{page.booking}</span>
          </div>
        ) : (
          <div className="cd">
            <h2>{page.location}</h2>
            <span>{page.where}</span>
          </div>
        )}
      </div>
    </div>
  );
}

interface PreviewProps {
  url: string;
  report: (state: PreviewState | undefined) => void;
  retry: () => void;
}
export function Preview({ url, report, retry }: PreviewProps) {
  const { shell } = useClient();
  const host = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const [status, setStatus] = useState<"opening" | "ready" | "error">("opening");
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    const previewId = crypto.randomUUID();
    let frame = 0;
    let last = "";
    let ready = false;
    let received = false;
    function bounds() {
      frame = 0;
      if (!ready || !el || disposed) return;
      const rect = el.getBoundingClientRect();
      const x = Math.round(Math.max(0, rect.left)),
        y = Math.round(Math.max(0, rect.top));
      const width = Math.max(0, Math.round(Math.min(innerWidth, rect.right)) - x);
      const height = Math.max(0, Math.round(Math.min(innerHeight, rect.bottom)) - y);
      const layers = document.querySelectorAll('.ly .shade, [role="dialog"],dialog[open]');
      const covered = Array.from(layers).some(
        (layer) =>
          !layer.contains(el) && !layer.closest(".ly")?.contains(el) && layer.checkVisibility(),
      );
      const visible =
        !!width &&
        !!height &&
        !document.hidden &&
        !covered &&
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const box = { x, y, width, height };
      const key = JSON.stringify([visible, box]);
      if (key === last) return;
      last = key;
      void shell.previewBounds({ previewId, bounds: box, visible, zoom: 1 }).catch(() => {
        if (!disposed) {
          last = "";
          toast(t.sizeError);
        }
      });
    }
    const place = () => {
      if (!frame) frame = requestAnimationFrame(bounds);
    };
    const resize = new ResizeObserver(place);
    resize.observe(el);
    const layers = new MutationObserver(place);
    layers.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("visibilitychange", place);
    document.addEventListener("transitionend", place);
    function update(state: PreviewState) {
      if (disposed || state.previewId !== previewId) return;
      ready = !state.error;
      setStatus(ready ? "ready" : "error");
      report(state);
      if (!ready) {
        last = "";
        void shell
          .previewBounds({
            previewId,
            bounds: { x: 0, y: 0, width: 0, height: 0 },
            visible: false,
            zoom: 1,
          })
          .catch(() => {});
      } else place();
    }
    const off = shell.subscribe((e) => {
      if (e.type === "preview" && e.state.previewId === previewId) {
        received = true;
        update(e.state);
      }
    });
    const close = () => void shell.previewClose({ previewId }).catch(() => {});
    report(undefined);
    void shell.previewOpen({ previewId, url }).then(
      (state) => {
        if (disposed) close();
        else if (!received) update(state);
      },
      () => {
        if (!disposed) setStatus("error");
      },
    );
    return () => {
      disposed = true;
      off();
      resize.disconnect();
      layers.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("visibilitychange", place);
      document.removeEventListener("transitionend", place);
      close();
    };
  }, [shell, url, report, toast]);
  return (
    <div className="web web-host" ref={host}>
      {status === "opening" ? (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      ) : (
        status === "error" && (
          <Empty>
            {t.failed}
            <Button onClick={retry}>{t.retry}</Button>
          </Empty>
        )
      )}
    </div>
  );
}
