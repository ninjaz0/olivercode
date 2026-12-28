import { useLayoutEffect, useRef } from "react";
import { useClient } from "../../app/client.tsx";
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

export function Preview({ previewId, zoom }: { previewId: string; zoom: number }) {
  const { shell } = useClient();
  const host = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const placeNow = useRef<() => void>(() => {});
  const factor = useRef(zoom);
  useLayoutEffect(() => {
    factor.current = zoom;
    placeNow.current();
  }, [zoom]);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false,
      frame = 0,
      last = "";
    function bounds() {
      frame = 0;
      if (!el || disposed) return;
      const rect = el.getBoundingClientRect();
      const x = Math.round(Math.max(0, rect.left)),
        y = Math.round(Math.max(0, rect.top));
      const width = Math.max(0, Math.round(Math.min(innerWidth, rect.right)) - x);
      const height = Math.max(0, Math.round(Math.min(innerHeight, rect.bottom)) - y);
      // Dialogs are reported synchronously by preload. Keep the mounted page's
      // rectangle so editing a frozen frame doesn't start the tab sleep timer.
      const visible =
        !!width &&
        !!height &&
        !document.hidden &&
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const box = { x, y, width, height };
      const key = JSON.stringify([visible, box, factor.current]);
      if (key === last) return;
      last = key;
      void shell
        .previewBounds({ previewId, bounds: box, visible, zoom: factor.current })
        .catch(() => {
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
    placeNow.current = place;
    place();
    return () => {
      disposed = true;
      resize.disconnect();
      layers.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("visibilitychange", place);
      document.removeEventListener("transitionend", place);
      void shell
        .previewBounds({
          previewId,
          visible: false,
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          zoom: factor.current,
        })
        .catch(() => {});
    };
  }, [shell, previewId, toast]);
  return <div className="web web-host" ref={host} />;
}
