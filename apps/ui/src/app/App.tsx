import { type AppClient, ShellApi } from "@olivercode/contracts";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import "./workflows.css";
import { DraftStatus } from "../composer/DraftStatus.tsx";
import { flushDrafts } from "../composer/save.ts";
import { BoardHost } from "../computers/Board.tsx";
import { useComputers } from "../computers/state.tsx";
import { Button, Empty } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { hasLayer, ToastHost, useToast } from "../kit/overlay.tsx";
import { useScheduleNotices } from "../pages/auto/notices.ts";
import { ImportDialog } from "../pages/settings/ai/ImportDialog.tsx";
import { HealthNotices } from "../pages/settings/health/Notices.tsx";
import { errors as remoteErrors, w as remoteWords } from "../pages/settings/remote/text.ts";
import { OutsideConsent } from "../pages/settings/tools/Outside.tsx";
import { Activity } from "../pages/task/Activity.tsx";
import { SecretPasteGuard } from "../pages/task/Secret.tsx";
import { resolveBindings } from "../shortcuts/bindings.ts";
import { useNavigation } from "../shortcuts/navigation.ts";
import { KeysContext, useKeys } from "../shortcuts/useKeys.ts";
import { ThemeContext, useTheme } from "../theme/Theme.tsx";
import { useSounds } from "../theme/useSounds.ts";
import { useClient } from "./client.tsx";
import { command, failure } from "./commands.ts";
import { Dialog } from "./Dialog.tsx";
import { Header } from "./Header.tsx";
import { frontPanel } from "./organize/Behavior.tsx";
import { useLinksMenu } from "./organize/copy.ts";
import { o } from "./organize/text.ts";
import { SideGrip } from "./organize/Width.tsx";
import { owner, returnHere, useAway } from "./ownership.ts";
import { usePrompts } from "./prompts.ts";
import { currentRoute, go, hasLeaveGuard, type Route, requestQuit, useRoute } from "./route.ts";
import { Search } from "./Search.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { StatusBar } from "./StatusBar.tsx";
import { useSettings } from "./settings.tsx";
import { composing, useOperation, useSave } from "./shared.tsx";
import type { ShortcutId } from "./shortcuts.ts";
import { isBusy } from "./status.ts";
import { useApp, useStore } from "./store.ts";
import type { SaveTool } from "./TaskMenu.tsx";
import { useTaskMenu } from "./TaskMenu.tsx";
import { remember } from "./tabs/companion.ts";
import { useWorkspaceNavigation } from "./tabs/navigation.ts";
import { Switcher, type SwitchMode } from "./tabs/Switcher.tsx";
import { openTaskAsTool } from "./taskTool.ts";
import { text } from "./text.ts";
import { UndoContext, useUndoHistory } from "./undo.ts";
import { noticeOf, titleInsets } from "./window.ts";

// One file per page, loaded when opened. Each page fills the grid cells it needs itself.
const TabBar = lazy(() => import("./tabs/index.tsx"));
const CopyProvider = lazy(() => import("../pages/task/CopyActions.tsx"));
const PrPage = lazy(() => import("../pages/pr/PrPage.tsx"));
const TaskPage = lazy(() => import("../pages/task/TaskPage.tsx"));
const NewPage = lazy(() => import("../pages/start/NewPage.tsx"));
const WelcomePage = lazy(() => import("../pages/start/WelcomePage.tsx"));
const BatchPage = lazy(() => import("../pages/board/BatchPage.tsx"));
const BoardPage = lazy(() => import("../pages/board/BoardPage.tsx"));
const ToolsPage = lazy(() => import("../pages/tools/ToolsPage.tsx"));
const AutoPage = lazy(() => import("../pages/auto/AutoPage.tsx"));
const IssuesPage = lazy(() => import("../pages/issues/IssuesPage.tsx"));
const UsagePage = lazy(() => import("../pages/usage/UsagePage.tsx"));
const SettingsPage = lazy(() => import("../pages/settings/SettingsPage.tsx"));

function Page() {
  const route = useRoute();
  const store = useStore();
  const found = useApp((s) => route.page !== "task" || s.tasks.has(route.taskId));
  const away = useAway(route.page === "task" ? route.taskId : undefined);
  if (away && route.page === "task")
    return (
      <main className="mid pn">
        <Empty>
          {o.detached}{" "}
          <Button size="sm" onClick={() => go({ page: "task", taskId: route.taskId })}>
            {o.focus}
          </Button>{" "}
          <Button size="sm" onClick={() => void returnHere(route.taskId)}>
            {o.return}
          </Button>
        </Empty>
      </main>
    );
  if (!found)
    return (
      <main className="mid pn">
        <Empty>
          {text.lostTask}{" "}
          <Button size="sm" onClick={() => void store.refresh()}>
            {text.retry}
          </Button>
        </Empty>
      </main>
    );
  switch (route.page) {
    case "pr":
      return <PrPage route={route} key={JSON.stringify(route)} />;
    case "task":
      return <TaskPage key={route.taskId} taskId={route.taskId} />;
    case "new":
      return <NewPage key={route.groupId ?? ""} />;
    case "welcome":
      return <WelcomePage />;
    case "batch":
      return <BatchPage key={route.batchId} route={route} />;
    case "board":
      return <BoardPage />;
    case "tools":
      return <ToolsPage />;
    case "auto":
      return <AutoPage />;
    case "issues":
      return <IssuesPage />;
    case "usage":
      return <UsagePage />;
    case "settings":
      return <SettingsPage />;
  }
}
interface Hooks {
  onSaveTool?: SaveTool;
  onImport?: () => void;
}
type Info = Awaited<ReturnType<AppClient["shell"]["info"]>>;
function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setMatches(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [query]);
  return [matches, setMatches] as const;
}
export function App(props: Hooks) {
  const client = useClient();
  const { controller } = useComputers();
  const [info, setInfo] = useState<Info>();
  const [infoError, setInfoError] = useState(false);
  const current = useRoute();
  const away = useAway(current.page === "task" ? current.taskId : undefined);
  const { page } = current;
  const { settings } = useSettings();
  const { sidebar } = settings;
  const windowRef = useRef<HTMLDivElement>(null);
  const [systemDark, setSystemDark] = useMedia("(prefers-color-scheme: dark)");
  const [narrow] = useMedia("(width < 1260px)");
  const right = page === "tools" || (page === "task" && !away && sidebar.rightOpen);
  const side =
    !owner &&
    (page === "tools" ||
      page === "settings" ||
      (page !== "welcome" && sidebar.open && !(right && narrow)));
  const dark = settings.theme === "dark" || (settings.theme === "system" && systemDark);
  useEffect(() => {
    let active = true;
    void client.shell.info({}).then(
      (i) => {
        if (active) setInfo(i);
      },
      () => {
        if (active) setInfoError(true);
      },
    );
    const keyboard = () => windowRef.current?.setAttribute("data-keyboard", "");
    const pointer = () => windowRef.current?.removeAttribute("data-keyboard");
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("pointerdown", pointer, true);
    return () => {
      active = false;
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("pointerdown", pointer, true);
    };
  }, [client]);
  const mac = info?.platform === "darwin";
  const insets = titleInsets(info);
  const theme = useTheme(dark);
  const keys = useMemo(() => resolveBindings(mac, settings), [mac, settings]);
  const style = {
    "--title-left": `${insets.left}px`,
    "--title-right": `${insets.right}px`,
    "--title-height": `${insets.height}px`,
    "--oc-side-width": `${settings.organizer?.width ?? 272}px`,
    "--oc-width": `${page === "tools" ? 380 : (sidebar.rightWidth ?? 372)}px`,
    ...theme.vars,
  } as CSSProperties;
  return (
    <div
      ref={windowRef}
      style={style}
      className={cx(
        "win",
        page === "board" && "pg-board",
        !side && "noside",
        (!right || frontPanel(current, settings)) && "noright",
      )}
      data-os={mac ? "mac" : "win"}
      data-theme={dark ? "dark" : "light"}
      data-smoothing={settings.appearance?.smoothing === false ? "off" : "on"}
      data-contrast={theme.colors.high ? "high" : "normal"}
      data-details={settings.appearance?.details?.join(" ")}
      data-vision={settings.appearance?.vision ?? "normal"}
      data-motion={settings.motion}
      data-page={page}
    >
      <ThemeContext.Provider value={theme}>
        <KeysContext.Provider value={keys}>
          <ToastHost>
            {!controller && (
              <>
                {!owner && <HealthNotices />}
                <Activity />
                <Workspace
                  {...props}
                  mac={mac}
                  dark={dark}
                  right={right}
                  side={side}
                  version={info?.version}
                  infoError={infoError}
                  systemTheme={setSystemDark}
                />
              </>
            )}
            <BoardHost />
          </ToastHost>
        </KeysContext.Provider>
      </ThemeContext.Provider>
    </div>
  );
}

type WindowState = {
  mac: boolean;
  dark: boolean;
  right: boolean;
  side: boolean;
  version?: string;
  infoError: boolean;
  systemTheme: (dark: boolean) => void;
};
function Workspace({
  onSaveTool,
  onImport,
  mac,
  dark,
  side,
  right,
  version,
  infoError,
  systemTheme,
}: Hooks & WindowState) {
  const client = useClient();
  const store = useStore();
  const ready = useApp((s) => s.ready);
  const syncError = useApp((s) => s.syncError);
  const { settings } = useSettings();
  const { sidebar } = settings;
  const save = useSave();
  useScheduleNotices();
  usePrompts(!owner && ready && !syncError);
  const playSound = useSounds();
  const route = useRoute();
  const { page } = route;
  const taskArea =
    page === "new" ||
    page === "task" ||
    page === "batch" ||
    page === "auto" ||
    page === "usage" ||
    page === "pr" ||
    page === "issues";
  const toast = useToast();
  useEffect(() => {
    if (owner) return;
    return client.remote.subscribe(({ stopped, pairing }) => {
      if (pairing) toast(remoteWords.newRequest);
      if (stopped) toast(remoteErrors[stopped] ?? remoteWords.stopped);
    });
  }, [client, toast]);
  useEffect(() => {
    if (!owner || !ready) return;
    const failed = () => toast(o.draftError);
    window.addEventListener("oc-save-failed", failed);
    void window.taskWindows?.request({ type: "ready" }).catch(failed);
    return () => window.removeEventListener("oc-save-failed", failed);
  }, [ready, toast]);
  // Keep pending receipts and the undo history alive across page changes.
  const [copiesLoaded, keepCopies] = useState(false);
  const withCopies = copiesLoaded || page === "task" || page === "batch" || page === "board";
  const [switcher, setSwitcher] = useState<SwitchMode>();
  const { copy } = useLinksMenu();
  const [search, setSearch] = useState(false);
  const [quit, setQuit] = useState(false);
  const [draftLoss, setDraftLoss] = useState(false);
  const [importing, setImporting] = useState(false);
  const { undo, undoNow, offerUndo } = useUndoHistory((e) => toast(failure(e)));
  const markMenu = useTaskMenu({ mac, offerUndo, onFinished: () => {} });
  const remembered = useRef<Route>({ page: "new" });
  const launched = useRef(false);
  const lastRead = useRef<string>(undefined);
  const { busy, run } = useOperation();
  const unfinished = useApp((s) => (quit ? [...s.tasks.values()].filter(isBusy).length : 0));

  useLayoutEffect(() => {
    if (!ready || launched.current) return;
    launched.current = true;
    const { agents, tasks } = store.get();
    const available = [...agents.values()].some(
      ({ status: s }) =>
        s.installed &&
        (s.login === "authenticated" ||
          s.login === "not_required" ||
          (s.login === "unknown" && !s.capabilities.authStatus)),
    );
    // The browser seed has tasks but no installed programs or persisted preferences.
    if (
      !settings.welcomed &&
      !available &&
      (window.olivercode || !tasks.size) &&
      currentRoute().page === "new"
    )
      go({ page: "welcome" });
  }, [ready, store, settings.welcomed]);
  useEffect(() => {
    if (infoError) toast(text.windowInfo);
  }, [infoError, toast]);
  const routed = useEffectEvent((next: Route) => {
    if (withCopies) keepCopies(true);
    if (next.page === "new" || next.page === "task" || next.page === "batch")
      remembered.current = next;
    if (next.page !== "task") {
      lastRead.current = undefined;
      return;
    }
    remember(next.taskId);
    if ((next.panel || next.beside) && !sidebar.rightOpen)
      void save({ sidebar: { ...sidebar, rightOpen: true } });
    if (lastRead.current === next.taskId) return;
    lastRead.current = next.taskId;
    if (store.get().tasks.get(next.taskId)?.unread)
      void command(client.engine, { type: "mark_read", taskId: next.taskId, unread: false }).catch(
        (e) => toast(failure(e)),
      );
  });
  useEffect(() => {
    if (ready) routed(route);
  }, [route, ready]);

  const closing = useRef(false);
  const confirmQuit = () => {
    if (hasLeaveGuard()) setQuit(false);
    requestQuit(
      () =>
        void run(async () => {
          closing.current = true;
          try {
            if (!(await flushDrafts(client.engine)) && !draftLoss) {
              closing.current = false;
              setDraftLoss(true);
              setQuit(true);
              return;
            }
            await client.shell.quit({});
            setQuit(false);
          } catch (error) {
            closing.current = false;
            throw error;
          }
        }, text.quitFailed),
    );
  };
  const shellEvent = useEffectEvent((incoming: unknown) => {
    const event = ShellApi.events.safeParse(incoming).data;
    if (!event) return;
    if (event.type === "sound") playSound(event.event, event.at);
    else if (event.type === "system_theme") systemTheme(event.dark);
    else if (event.type === "go") {
      setSearch(false);
      if (event.to === "task") {
        if (event.taskId) go({ page: "task", taskId: event.taskId });
        else returnTask();
      } else go({ page: event.to });
    } else if (event.type === "quit_requested") {
      if (busy || closing.current || quit) return;
      if (!ready || syncError || [...store.get().tasks.values()].some(isBusy)) setQuit(true);
      else confirmQuit();
    } else if (event.type === "window" && event.focused) void store.refresh();
    else {
      const notice = noticeOf(event);
      if (notice)
        toast({
          text: notice.message,
          action: {
            label: text.view,
            run: () => {
              setSearch(false);
              go({ page: "task", taskId: notice.taskId });
            },
          },
        });
    }
  });
  useEffect(() => {
    const unsubscribe = client.shell.subscribe((e) => shellEvent(e));
    const focus = () => void store.refresh();
    const unload = (e: BeforeUnloadEvent) => {
      if (!closing.current && hasLeaveGuard()) e.preventDefault();
    };
    window.addEventListener("focus", focus);
    window.addEventListener("beforeunload", unload);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", focus);
      window.removeEventListener("beforeunload", unload);
    };
  }, [client, store]);

  const returnTask = () => {
    const last = remembered.current;
    if (last.page === "task" && store.get().tasks.has(last.taskId)) go(last);
    else if (last.page === "batch") go(last);
    else if (last.page === "new" && !last.scratch) go(last);
    else go({ page: "new" });
  };
  function toggleSide() {
    if (!taskArea) return;
    void save({
      sidebar: {
        ...sidebar,
        open: !side,
        ...(!side && right && matchMedia("(width < 1260px)").matches && { rightOpen: false }),
      },
    });
  }
  const keys = useKeys();
  const { tabs, takeOver } = useWorkspaceNavigation();
  const navigate = useNavigation(dark, takeOver);
  const key = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || composing(e) || hasLayer() || !ready || page === "welcome") return;
    if (e.target instanceof Element && e.target.closest(".xterm")) return;
    const match = (id: ShortcutId) => keys.match(e, id);
    const editable =
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || !!e.target.closest("input,textarea,select,.xterm"));
    if (match("projects")) setSwitcher("projectSearch");
    else if (match("recentTasks")) setSwitcher("recentTasks");
    else if (match("reopen") && tabs.current?.reopen()) e.preventDefault();
    else if (
      route.page === "task" &&
      (match("copyTaskLink") || match("copyPullLink") || match("pin") || match("read"))
    ) {
      const task = store.get().tasks.get(route.taskId);
      if (!task) return;
      if (match("pin")) markMenu.mark([route.taskId], "pin", !task.pinned);
      else if (match("read")) markMenu.mark([route.taskId], "mark_read", !task.unread);
      else void copy(task, match("copyTaskLink") ? "copyLink" : "copyPull");
    } else if (match("search")) setSearch(true);
    else if (match("new")) go({ page: "new" });
    else if (match("scratch")) go({ page: "new", scratch: true });
    else if (match("task")) returnTask();
    else if (match("board")) go({ page: "board" });
    else if (match("tools")) go({ page: "tools" });
    else if (match("usage")) go({ page: "usage" });
    else if (match("settings")) go({ page: "settings" });
    else if (match("sidebar") && taskArea) toggleSide();
    else if (match("undo") && undo && !editable) undoNow();
    else if (route.page === "task" && (match("changes") || match("terminal"))) {
      const panel = match("changes") ? "changes" : "terminal";
      go({
        page: "task",
        taskId: route.taskId,
        panel: right && panel === route.panel ? undefined : panel,
      });
    } else if (route.page === "task" && match("find")) go({ ...route, find: true });
    else if (
      route.page === "task" &&
      route.beside &&
      (match("close") || (!editable && e.key === "Escape"))
    )
      go({ page: "task", taskId: route.taskId });
    else if (route.page === "task" && route.panel && e.key === "Escape" && !editable)
      go({ page: "task", taskId: route.taskId });
    else if (!navigate(e)) return;
    e.preventDefault();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (!e.repeat) key(e);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <>
      <SecretPasteGuard />
      {owner ? (
        <header className="hd">
          <div>
            <b className="brand">{text.brand}</b>
          </div>
          <div>
            <Button
              size="sm"
              onClick={() => void save({ sidebar: { ...sidebar, rightOpen: !right } })}
            >
              {o.cards}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (owner) void returnHere(owner);
              }}
            >
              {o.return}
            </Button>
          </div>
        </header>
      ) : (
        <Header
          side={side}
          right={right}
          toggleSide={toggleSide}
          toggleRight={() => void save({ sidebar: { ...sidebar, rightOpen: !right } })}
          returnTask={returnTask}
        />
      )}
      {!owner && ready && taskArea && <SideGrip side={side} />}
      {!owner && ready && taskArea && settings.showTabs && (
        <Suspense fallback={null}>
          <TabBar ref={tabs} mac={mac} />
        </Suspense>
      )}
      {!owner && ready && taskArea && (
        <Sidebar
          search={() => setSearch(true)}
          mac={mac}
          offerUndo={offerUndo}
          onSaveTool={onSaveTool ?? ((task) => openTaskAsTool(store, task))}
        />
      )}
      {ready ? (
        <Suspense
          fallback={
            <main className="pn oc-loading">
              <Empty>{text.loading}</Empty>
            </main>
          }
        >
          <UndoContext value={offerUndo}>
            {withCopies ? (
              <CopyProvider>
                <Page />
              </CopyProvider>
            ) : (
              <Page />
            )}
          </UndoContext>
        </Suspense>
      ) : (
        <main className="mid pn">
          <Empty>
            {syncError ? (
              <Button onClick={() => void store.refresh()}>{text.retry}</Button>
            ) : (
              text.loading
            )}
          </Empty>
        </main>
      )}
      <DraftStatus engine={client.engine} />
      {!owner && <StatusBar version={version} />}
      {markMenu.layer}
      {switcher && <Switcher mode={switcher} close={() => setSwitcher(undefined)} />}
      {search && (
        <Search
          dark={dark}
          close={() => setSearch(false)}
          onImport={onImport ?? (() => setImporting(true))}
        />
      )}
      {!owner && ready && <OutsideConsent />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {quit && (
        <Dialog
          icon="logo"
          quit
          title={text.quitTitle}
          body={
            [
              draftLoss && text.quitDraft,
              !ready || syncError
                ? text.offline
                : unfinished
                  ? text.quitBody(unfinished)
                  : undefined,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onClose={() => {
            setQuit(false);
            setDraftLoss(false);
          }}
          confirm={draftLoss ? text.quitDiscard : text.quit}
          danger
          busy={busy}
          onConfirm={confirmQuit}
        />
      )}
      {undo && (
        <div className="ly">
          <div className="toast oc-undo" role="status">
            <span className="el">{undo.message}</span>
            <button type="button" onClick={undoNow}>
              {text.undo}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
