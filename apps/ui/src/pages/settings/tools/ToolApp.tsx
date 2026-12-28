import "./app.css";
import type { AppClient } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Dialog } from "../../../app/Dialog.tsx";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { appProtocol } from "./appProtocol.ts";
import { appText as s, w } from "./text.ts";

type Page = Awaited<ReturnType<AppClient["connect"]["showApp"]>>;
export function ToolApp({
  taskId,
  turnId,
  appRef,
}: {
  taskId: string;
  turnId: string;
  appRef: string;
}) {
  const { connect } = useClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [page, set] = useState<Page | null>();
  const [full, expand] = useState(false);
  const [confirm, ask] = useState<{ detail: string; done: (value: boolean) => void }>();

  useEffect(() => {
    let active = true;
    const key = { taskId, turnId, appRef };
    let timer: ReturnType<typeof setTimeout>;
    async function watch() {
      const state = await connect.appLive(key).catch(() => ({ live: false }));
      if (!active) return;
      if (state.live) timer = setTimeout(watch, 1500);
      else set((p) => p && { ...p, live: false });
    }
    async function load() {
      const dark = document.querySelector(".win")?.getAttribute("data-theme") === "dark";
      const result = await connect.showApp({ ...key, dark }).catch(() => null);
      if (!active) return;
      set(result);
      if (result?.live) void watch();
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    });
    if (container.current) observer.observe(container.current);
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [connect, taskId, turnId, appRef]);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node || !page) return;
    const protocol = appProtocol(
      page,
      (data) => node.contentWindow?.postMessage(data, "*"),
      async ({ tool, args }) => {
        if (
          !window.olivercode &&
          !(await new Promise<boolean>((done) =>
            ask({ done, detail: JSON.stringify(args, null, 2) }),
          ))
        )
          throw new Error("denied");
        return connect.appAction({ taskId, turnId, appRef, tool, args });
      },
      () => expand(false),
    );
    function receive(e: MessageEvent) {
      if (e.source === node?.contentWindow && e.origin === "null") void protocol.receive(e.data);
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      protocol.close();
    };
  }, [connect, taskId, turnId, appRef, page]);
  useEffect(() => {
    const box = container.current;
    if (!box || !full || confirm) return;
    box.showPopover();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !confirm) expand(false);
    };
    window.addEventListener("keydown", onEscape);
    return () => {
      if (box.matches(":popover-open")) box.hidePopover();
      window.removeEventListener("keydown", onEscape);
    };
  }, [full, confirm]);
  return (
    <div className="oc-widget" ref={container} popover={full && !confirm ? "manual" : undefined}>
      <div className="f">
        <b>{page?.server || w.app}</b>
        <span className="k2 t12">
          {page === undefined ? <Spinner /> : !page ? null : page.live ? s.active : s.readOnly}
        </span>
        <span className="sp" />
        {page?.url && (
          <Button size="sm" onClick={() => expand(!full)}>
            {full ? s.collapse : s.expand}
          </Button>
        )}
      </div>
      {page?.url ? (
        <iframe
          ref={frame}
          title={w.app}
          src={page.url}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts"
          inert={!page.live}
        />
      ) : page === null ? (
        <Button
          onClick={() => {
            void connect
              .showApp({ taskId, turnId, appRef, dark: false })
              .then(set, () => set(null));
          }}
        >
          {w.expired} · {w.retry}
        </Button>
      ) : null}
      {confirm && (
        <Dialog
          title={s.approve(page?.tool ?? "")}
          busy={false}
          confirm={s.allow}
          onClose={() => {
            confirm.done(false);
            ask(undefined);
          }}
          onConfirm={() => {
            confirm.done(true);
            ask(undefined);
          }}
        >
          <pre>{confirm.detail}</pre>
        </Dialog>
      )}
    </div>
  );
}
