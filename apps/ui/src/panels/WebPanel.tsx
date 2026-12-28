import type {
  AppClient,
  Attachment,
  BrowserDisplay,
  BrowserElement,
  PreviewState,
  Task,
} from "@olivercode/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { go } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { Button, Empty, IconButton, Segmented, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { hasLayer, useToast } from "../kit/overlay.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useTerminals } from "./TerminalPanel/sessions.ts";
import { previewAddress, searchUrl, webAddress } from "./WebPanel/address.ts";
import { Control } from "./WebPanel/Control.tsx";
import { Draw, Trial } from "./WebPanel/Draw.tsx";
import { Find } from "./WebPanel/Find.tsx";
import { type Frame, Pick } from "./WebPanel/Pick.tsx";
import { Preview, Sample } from "./WebPanel/Preview.tsx";
import { Record } from "./WebPanel/Record.tsx";
import { Tools } from "./WebPanel/Tools.tsx";
import { changed, dimensions, hostName } from "./WebPanel/tabs.ts";
import { t } from "./WebPanel/text.ts";
import "./WebPanel/style.css";

export { webAddress };

type Action = Parameters<AppClient["shell"]["previewAct"]>[0]["action"];
export interface WebPanelProps {
  task: Task;
  path?: string;
  onAttach?: (
    attachment: Attachment,
    reference?: { label: string; text: string },
  ) => false | undefined | Promise<undefined | false>;
}
export function WebPanel(props: WebPanelProps) {
  return (
    <Web key={JSON.stringify([props.task.taskId, props.task.workDir, props.path])} {...props} />
  );
}
const drafts = new Map<string, string>();
function Web({ task, path, onAttach }: WebPanelProps) {
  const { taskId } = task;
  const { shell } = useClient();
  const {
    settings: { browser },
  } = useSettings();
  const keys = useKeys();
  const address = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { sessions, error, reload } = useTerminals(task);
  const toast = useToast();
  const [profiles, setProfiles] = useState<Awaited<ReturnType<typeof shell.previewProfiles>>>();
  const [identity, setIdentity] = useState<string>();
  const [clearing, clear] = useState(false);
  const [tabs, setTabs] = useState<PreviewState[]>([]);
  const [ready, loaded] = useState(false);
  const [active, select] = useState("");
  const [input, setInput] = useState(drafts.get(taskId));
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const [drawing, draw] = useState<string>();
  const [frame, freeze] = useState<Frame>();
  const [style, trial] = useState<BrowserElement>();
  const [find, showFind] = useState(false);
  const [menu, more] = useState(false);
  const [tools, showTools] = useState(false);
  const [float, setFloat] = useState(!!onAttach && browser.float);
  const [left, setLeft] = useState(false);
  const page = tabs.find((tab) => tab.previewId === active);
  const current = page?.url;
  const display =
    current?.replace(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/$/i, "$1$2") ?? "";
  const mock = !window.olivercode;
  const initial = useRef(false);
  const automatic = previewAddress(sessions);
  const report = useCallback((state: PreviewState) => setTabs((old) => changed(old, state)), []);
  function edit(value?: string) {
    setSearch(undefined);
    setInvalid(false);
    setInput(value);
    if (value === undefined) drafts.delete(taskId);
    else drafts.set(taskId, value);
  }
  function choose(id: string) {
    edit();
    clear(false);
    draw(undefined);
    trial(undefined);
    freeze(undefined);
    setIdentity(undefined);
    select(id);
    showFind(false);
    more(false);
    showTools(false);
    if (!id) requestAnimationFrame(() => address.current?.focus());
  }
  async function run(work: () => Promise<void>, message: string = t.failed) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (e) {
      toast(e instanceof Error && e.message === "preview_limit" ? t.limit : message);
    } finally {
      setBusy(false);
    }
  }
  function open(url: string, id?: string, identity?: string) {
    void run(async () => {
      const state = await shell.previewOpen({
        taskId,
        previewId: id ?? crypto.randomUUID(),
        url,
        display: browser.display,
        identity,
      });
      report(state);
      choose(state.previewId);
    });
  }
  const reveal = useEffectEvent(choose);
  useEffect(() => {
    let disposed = false;
    const off = shell.subscribe((e) => {
      if (e.type !== "preview" || e.state.taskId !== taskId) return;
      report(e.state);
      if (e.state.shortcut === "show") reveal(e.state.previewId);
      if (e.state.shortcut === "address") {
        address.current?.focus();
        address.current?.select();
      }
      if (e.state.shortcut === "find") showFind(true);
    });
    void shell.previewProfiles({}).then(
      (p) => {
        if (!disposed) setProfiles(p);
      },
      () => {
        if (!disposed) toast(t.profileError);
      },
    );
    void shell.previewList({ taskId }).then(
      (result) => {
        if (disposed) return;
        setTabs((old) => old.reduce(changed, result.tabs));
        select(result.active ?? result.tabs[0]?.previewId ?? "");
        loaded(true);
      },
      () => {
        if (!disposed) {
          toast(t.failed);
          loaded(true);
        }
      },
    );
    return () => {
      disposed = true;
      off();
    };
  }, [shell, taskId, report, toast]);
  useEffect(() => {
    if (initial.current || !ready || (!path && !sessions && !error)) return;
    initial.current = true;
    if (path?.startsWith("preview:")) {
      const id = path.slice(8);
      if (tabs.some((tab) => tab.previewId === id)) choose(id);
      return;
    }
    const target = path ? webAddress(path) : tabs.length ? undefined : automatic;
    if (!target || input !== undefined) return;
    const existing = tabs.find((tab) => tab.url === target);
    if (existing) select(existing.previewId);
    else if (!tabs.some((tab) => tab.phase === "restore")) open(target);
  });
  function navigate() {
    const value = webAddress(input ?? current ?? "");
    if (!value) {
      const target = searchUrl(input ?? "", browser);
      if (target) {
        setSearch(target);
        return;
      }
      setInvalid(true);
      return;
    }
    initial.current = true;
    open(value, page?.previewId, identity);
  }
  function act(action: Action) {
    if (!page) return;
    more(false);
    void run(async () => {
      await shell.previewAct({ previewId: page.previewId, action });
    });
  }
  function change(patch: Partial<BrowserDisplay>) {
    if (!page) return;
    const display = { ...(page.display ?? browser.display), ...patch };
    void shell
      .previewDisplay({ previewId: page.previewId, display })
      .catch(() => toast(t.sizeError));
  }
  function close(tab: PreviewState) {
    void run(async () => {
      await shell.previewClose({ previewId: tab.previewId });
      if (tab === page) choose(tabs.find((p) => p !== tab)?.previewId ?? "");
    });
  }
  function pick() {
    if (!page) return;
    void run(
      async () => {
        freeze(await shell.previewFreeze({ previewId: page.previewId }));
      },
      mock ? t.mockOnly : t.shotError,
    );
  }
  function shot() {
    if (!page || !onAttach) return;
    void run(
      async () => {
        const { data } = await shell.previewShot({ previewId: page.previewId });
        if ((await onAttach({ type: "image", mimeType: "image/png", data })) === false) return;
        toast(t.shotDone);
      },
      mock ? t.mockOnly : t.shotError,
    );
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        hasLayer() ||
        e.defaultPrevented ||
        busy ||
        e.isComposing ||
        (e.target instanceof Element && e.target.closest(".xterm"))
      )
        return;
      if (e.key === "Escape" && (menu || tools || float)) {
        if (menu) more(false);
        else if (tools) showTools(false);
        else setFloat(false);
      } else if (keys.match(e, "webAddress")) {
        address.current?.focus();
        address.current?.select();
      } else if (keys.match(e, "webReload") && page) act("reload");
      else if (keys.match(e, "find") && page && panel.current?.contains(document.activeElement))
        showFind(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });
  const live = page?.phase === "live" && !page.error;
  const profile = page?.identity ?? identity ?? profiles?.current;
  const choices = [
    { id: "task", name: t.taskProfile },
    { id: "private", name: t.private },
    ...(profiles?.items ?? []),
  ];
  function clearData(action: "cache" | "clear") {
    if (!page?.identity) return;
    const { identity, previewId } = page;
    void run(async () => {
      setProfiles(await shell.previewProfile({ action, identity, previewId }));
      if (action === "clear") choose("");
      else more(false);
      toast(t.cleared);
    }, t.profileError);
  }
  const device = page?.display?.size;
  return (
    <div ref={panel} className={cx("web-panel", float && "web-float", left && "web-left")}>
      {(tabs.length > 0 || float) && (
        <div className="web-tabs">
          <div className="web-strip">
            {tabs.map((tab) => (
              <div key={tab.previewId} className={cx("web-tab", tab === page && "active")}>
                <button
                  type="button"
                  className="el t12"
                  title={tab.url}
                  aria-pressed={tab === page}
                  onClick={() => choose(tab.previewId)}
                >
                  {tab.phase === "sleep" && <span title={t.waiting}>◌ </span>}
                  {tab.title || hostName(tab.url)}
                </button>
                <IconButton
                  size="sm"
                  label={t.close + (tab.title || hostName(tab.url))}
                  icon="x"
                  onClick={() => close(tab)}
                />
              </div>
            ))}
          </div>
          <IconButton size="sm" label={t.add} icon="plus" onClick={() => choose("")} />
          {float && (
            <>
              <IconButton
                size="sm"
                label={t.move}
                icon={left ? "cr" : "cl"}
                onClick={() => setLeft(!left)}
              />
              <IconButton size="sm" label={t.dock} icon="sider" onClick={() => setFloat(false)} />
            </>
          )}
        </div>
      )}
      <div className="tl web-address">
        {page?.canGoBack && (
          <IconButton size="sm" icon="cl" label={t.back} onClick={() => act("back")} />
        )}
        {page?.canGoForward && (
          <IconButton size="sm" icon="cr" label={t.forward} onClick={() => act("forward")} />
        )}
        {live && (
          <IconButton
            size="sm"
            icon={page?.loading ? "stop" : "reload"}
            label={page?.loading ? t.stop : t.refresh}
            disabled={busy}
            onClick={() => act(page?.loading ? "stop" : "reload")}
          />
        )}
        <div className="addr m t12">
          {busy || page?.loading ? <Spinner /> : live && <span className="live" />}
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
        {live && (
          <>
            <Segmented
              size="sm"
              label={t.size}
              value={device ?? "pc"}
              onChange={(size) => change({ size, ...(size === "phone" ? dimensions.phone : {}) })}
              options={[
                { value: "pc", label: t.pc },
                { value: "phone", label: t.phone },
              ]}
            />
            {onAttach && (
              <IconButton
                size="sm"
                icon="pick"
                label={t.pick}
                disabled={busy || page.loading}
                onClick={pick}
              />
            )}
            {onAttach && (
              <IconButton
                icon="img"
                label={t.shot}
                size="sm"
                disabled={busy || page?.loading}
                onClick={shot}
              />
            )}
            {onAttach && page.identity === "task" && (
              <Record key={active} page={page} settings={browser} attach={onAttach} />
            )}
          </>
        )}
        <IconButton
          size="sm"
          icon="more"
          label={t.more}
          aria-expanded={menu}
          onClick={() => more(!menu)}
        />
        {current && (
          <IconButton
            size="sm"
            icon="ext"
            label={t.browser}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await shell.openUrl({ url: current });
              }, t.openError)
            }
          />
        )}
      </div>
      {page && live && onAttach && (
        <Control
          key={JSON.stringify([active, page.url, task.turnId])}
          page={page}
          task={task}
          menu={menu}
          hide={() => more(false)}
        />
      )}
      {profile && profile !== "task" && (
        <div className="web-banner t12">{choices.find((c) => c.id === profile)?.name}</div>
      )}
      {page?.controller === "login" && (
        <div className="web-banner t12">
          {t.loginActive}
          <Button size="sm" onClick={() => act("endLogin")}>
            {t.logged}
          </Button>
        </div>
      )}
      {page?.blockedPopup && (
        <div className="web-banner t12">
          <span className="el">拦下一个弹窗 · {page.blockedPopup}</span>
          <Button size="sm" onClick={() => act("openPopup")}>
            打开
          </Button>
          <Button size="sm" onClick={() => act("dismissPopup")}>
            忽略
          </Button>
        </div>
      )}
      {page?.notice && <div className="web-banner t12">{page.notice}</div>}
      {page?.download && (
        <div className="web-banner t12">
          <span className="el">{page.download.name}</span>
          {page.download.status === "completed"
            ? t.downloaded
            : page.download.status === "cancelled"
              ? t.cancelled
              : page.download.status === "interrupted"
                ? t.downloadError
                : t.download}
          <progress
            max={page.download.total || undefined}
            value={page.download.total ? page.download.received : undefined}
          />
          <Button size="sm" onClick={() => act("cancelDownload")}>
            {page.download.status === "progressing" ? t.cancel : t.close}
          </Button>
        </div>
      )}
      {search && (
        <div className="web-banner t12">
          <span className="el">把搜索词发给 {new URL(search).host}？</span>
          <Button size="sm" onClick={() => setSearch(undefined)}>
            取消
          </Button>
          <Button
            size="sm"
            onClick={() => {
              open(search, page?.previewId, identity);
              setSearch(undefined);
            }}
          >
            搜索
          </Button>
        </div>
      )}
      {invalid && (
        <span role="alert" className="rd">
          {t.invalid}
        </span>
      )}
      {menu && (
        <div className="web-menu">
          <label className="t12">
            {t.as}{" "}
            <select
              aria-label={t.as}
              value=""
              onChange={(e) => {
                const next = e.target.value;
                if (!next) return;
                if (current) {
                  const url = new URL(current);
                  open(url.origin + url.pathname, undefined, next);
                } else {
                  setIdentity(next);
                  more(false);
                  address.current?.focus();
                }
              }}
            >
              <option value="">{t.add}</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" onClick={() => go({ page: "settings", section: "web" })}>
            {t.manage}
          </Button>
          {page && (
            <>
              <Button size="sm" onClick={() => clear(true)}>
                {t.clear}
              </Button>
              <Button size="sm" onClick={() => clearData("cache")}>
                {t.cache}
              </Button>
            </>
          )}
          {clearing && (
            <div className="f t12">
              {t.clearWarn}
              <Button size="sm" onClick={() => clear(false)}>
                {t.cancel}
              </Button>
              <Button size="sm" kind="danger" onClick={() => clearData("clear")}>
                {t.confirm}
              </Button>
            </div>
          )}
          <Button size="sm" onClick={() => choose("")}>
            {t.add}
          </Button>
          {live && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  more(false);
                  showFind(true);
                }}
              >
                {t.find}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  more(false);
                  showTools(!tools);
                }}
              >
                {t.tools}
              </Button>
              {onAttach && (
                <Button
                  size="sm"
                  onClick={() => {
                    if (!page) return;
                    more(false);
                    void run(
                      async () =>
                        draw((await shell.previewShot({ previewId: page.previewId })).data),
                      t.shotError,
                    );
                  }}
                >
                  {t.draw}
                </Button>
              )}
              {!page.testing && (
                <Button size="sm" onClick={() => act("login")}>
                  {t.login}
                </Button>
              )}
              <Button size="sm" onClick={() => act("force")}>
                {t.force}
              </Button>
              {!page.testing && (
                <Button size="sm" onClick={() => act("devtools")}>
                  {t.devtools}
                </Button>
              )}
              {onAttach && (
                <Button
                  size="sm"
                  onClick={() => {
                    more(false);
                    setFloat(!float);
                  }}
                >
                  {float ? t.dock : t.floating}
                </Button>
              )}
              <Button size="sm" onClick={() => act("detach")}>
                {page?.detached ? t.dock : t.detach}
              </Button>
              <Button size="sm" onClick={() => act("sleep")}>
                {t.sleep}
              </Button>
            </>
          )}
        </div>
      )}
      {frame && page && onAttach && (
        <Pick
          frame={frame}
          page={page}
          attach={onAttach}
          root={task.workDir}
          close={() => freeze(undefined)}
          style={(el) => {
            freeze(undefined);
            trial(el);
          }}
        />
      )}
      {drawing && onAttach && (
        <Draw data={drawing} attach={onAttach} close={() => draw(undefined)} />
      )}
      {style && page && live && (
        <Trial target={style} previewId={active} close={() => trial(undefined)} />
      )}
      {live && tools && <Tools page={page} change={change} />}
      {live && find && <Find key={active} page={page} close={() => showFind(false)} />}
      {!ready ? (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      ) : page ? (
        page.error || page.phase === "restore" || page.phase === "sleep" ? (
          <Empty>
            {page.error ? t.failed : page.phase === "restore" ? t.restoreHint : t.waiting}
            <Button onClick={() => act("restore")}>
              {page.error ? t.retry : page.phase === "restore" ? t.restore : t.wake}
            </Button>
          </Empty>
        ) : (
          <div className={cx("pb web-page", mock && device === "phone" && "phone")}>
            {mock ? (
              <Sample booking={taskId === "form"} />
            ) : (
              <Preview key={active} previewId={active} zoom={page.display?.zoom ?? 1} />
            )}
            {page.detached && (
              <div className="web-docked">
                <Button onClick={() => act("detach")}>{t.dock}</Button>
              </div>
            )}
          </div>
        )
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
