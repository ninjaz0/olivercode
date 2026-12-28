import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Icon, IconButton, Spinner } from "../../ui/src/kit/basic.tsx";
import type { IconName } from "../../ui/src/kit/icons.ts";
import { Composer } from "./Composer.tsx";
import { Detail } from "./Detail.tsx";
import { phone, usePhone } from "./phone.ts";
import { capabilities, shareId } from "./platform.ts";
import { Settings, Usage } from "./Settings.tsx";
import type { Route } from "./session.ts";
import { Tasks } from "./Tasks.tsx";
import { words as w } from "./text.ts";
import "../../ui/src/styles/prototype.css";
import "./mobile.css";

const root = document.getElementById("phone") as HTMLElement;
const mode = () => localStorage.getItem("oc-theme") ?? "auto";
function theme() {
  root.dataset.theme = mode() === "auto" ? (capabilities.dark.matches ? "dark" : "light") : mode();
  document.documentElement.style.colorScheme = root.dataset.theme;
}
function App() {
  const {
    digits,
    fatal,
    cache,
    route,
    toast,
    wrongTime,
    online,
    offlineBox,
    pending,
    detail,
    newList,
  } = usePhone();
  const [color, set] = useState(mode);
  const [badLink, setBadLink] = useState(false);
  const [covered, cover] = useState(() => localStorage.getItem("oc-covered") === "yes");
  const page = route.page;
  const detailOpen = page === "detail" && !!route.taskId;
  const [wide, width] = useState(() => matchMedia("(min-width: 780px)").matches);
  useEffect(() => {
    const media = matchMedia("(min-width: 780px)");
    const listener = () => width(media.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, []);
  const shield = useCallback((value: boolean) => {
    localStorage.setItem("oc-covered", value ? "yes" : "no");
    cover(value);
  }, []);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape" && history.state) phone.back();
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        shield(true);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shield]);
  useEffect(() => {
    if (!toast || pending || !online || offlineBox) return;
    const timer = setTimeout(() => phone.toast(), 6000);
    return () => clearTimeout(timer);
  }, [toast, pending, online, offlineBox]);
  const connected = !!cache;
  useEffect(() => {
    if (!connected || !capabilities.worker) return;
    function receive(e: MessageEvent) {
      if (e.data?.type === "notice" && typeof e.data.locator === "string")
        void phone.locate(e.data.locator);
      if (
        e.data?.type === "share" &&
        phone.can("compose") &&
        phone.has("upload") &&
        confirm(w.share)
      ) {
        phone.attach("new", e.data.photos, typeof e.data.text === "string" ? e.data.text : "");
        phone.navigate({ page: "new" });
      }
    }
    navigator.serviceWorker.addEventListener("message", receive);
    if (shareId) navigator.serviceWorker.controller?.postMessage({ share: shareId });
    return () => navigator.serviceWorker.removeEventListener("message", receive);
  }, [connected]);
  if (covered)
    return (
      <div className="middle">
        <Icon name="logo" />
        <Button onClick={() => shield(false)}>{w.unlockPage}</Button>
      </div>
    );
  if (fatal || !cache)
    return (
      <div className="middle">
        <img src="/icon192.png" alt="OliverCode" />
        {wrongTime && <p role="alert">{w.clock}</p>}
        {fatal ? (
          <>
            <p>{fatal}</p>
            {phone.canPastePair() && (
              <>
                <p>{w.copyInvite}</p>
                <input
                  value=""
                  onChange={() => {}}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={w.paste}
                  placeholder={w.paste}
                  onPaste={(event) => {
                    event.preventDefault();
                    setBadLink(!phone.pastePair(event.clipboardData.getData("text/plain")));
                  }}
                />
                {badLink && <p role="alert">{w.wrongInvite}</p>}
              </>
            )}
            <Button onClick={() => location.reload()}>{w.again}</Button>
          </>
        ) : digits ? (
          <>
            <h2>
              {digits.slice(0, 2)} {digits.slice(2)}
            </h2>
            <p>{w.pairing}</p>
          </>
        ) : (
          <>
            <Spinner />
            {w.loading}
          </>
        )}
      </div>
    );
  const tabs: { page: Route["page"]; icon: IconName; label: string }[] = [
    { page: "tasks", icon: "list", label: w.tasks },
  ];
  if (cache.list?.tasks.some((t) => t.reviewUrl || t.reviews?.length))
    tabs.push({ page: "merge", icon: "merge", label: w.merge });
  if (cache.meters?.length) tabs.push({ page: "usage", icon: "chart", label: w.usage });
  tabs.push({ page: "settings", icon: "gear", label: w.settings });
  const last = detailOpen ? detail?.last : cache.last;
  const layout = detailOpen || page === "new";
  return (
    <>
      {wrongTime && (
        <p className="warning" role="alert">
          {w.clock}
        </p>
      )}
      {!online && (
        <div className="warning" role="status">
          {w.offline} {last && `${w.last} ${new Date(last).toLocaleString("zh-CN")}`}
          <Button onClick={phone.refresh}>{w.again}</Button>
        </div>
      )}
      {toast && (
        <div className="feedback" role="status">
          {toast}
          <IconButton label={w.dismiss} icon="x" onClick={() => phone.toast()} />
        </div>
      )}
      {offlineBox && (
        <div className="feedback">
          <span className="el">
            {w.onHold} ·{" "}
            {offlineBox.box === "settled"
              ? w.settle
              : offlineBox.box === "active"
                ? w.restore
                : w.later}{" "}
            · {cache.list?.tasks.find((t) => t.taskId === offlineBox.taskId)?.title}
          </span>
          {online && (
            <Button disabled={!!pending} onClick={() => void phone.write(offlineBox)}>
              {w.confirmBox}
            </Button>
          )}
          <Button onClick={() => phone.dropBox()}>{w.cancel}</Button>
        </div>
      )}
      <div className={`panes${wide && layout ? " wide" : ""}`}>
        <div className="pane master" hidden={!!layout && !wide}>
          {page === "settings" ? (
            <Settings
              theme={color}
              choose={(v) => {
                localStorage.setItem("oc-theme", v);
                theme();
                set(v);
              }}
              cover={() => shield(true)}
            />
          ) : page === "usage" ? (
            <Usage />
          ) : (
            <Tasks key={newList} merge={page === "merge"} />
          )}
          <nav className="ptab">
            {tabs.map((t) => (
              <button
                type="button"
                key={t.page}
                aria-current={
                  t.page === page || (layout && t.page === "tasks") ? "page" : undefined
                }
                onClick={() => phone.navigate({ page: t.page })}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </nav>
        </div>
        {detailOpen && route.taskId && (
          <div className="pane detail">
            <Detail key={route.taskId} id={route.taskId} />
          </div>
        )}
        {page === "new" && (
          <div className="pane detail">
            <header className="toolbar">
              <IconButton icon="cl" label={w.back} onClick={phone.back} />
              <h1>{w.new}</h1>
            </header>
            <Composer />
          </div>
        )}
      </div>
    </>
  );
}
theme();
capabilities.dark.addEventListener("change", theme);
if (capabilities.worker)
  void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
createRoot(root).render(<App />);
void phone.start();
