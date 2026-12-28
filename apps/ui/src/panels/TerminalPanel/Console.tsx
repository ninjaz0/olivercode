import type { TerminalInfo } from "@olivercode/contracts";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { composing, MenuItems } from "../../app/shared.tsx";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../../kit/overlay.tsx";
import { useAppearance } from "../../theme/Theme.tsx";
import { openFileAt } from "../FilesPanel/location.ts";
import { linkRoute } from "../WebPanel/address.ts";
import { type Destination, destination, linkClick, linksFor } from "./links.ts";
import { loginCode, pasteText } from "./loginInput.ts";
import { findInTerminal, quoteTerminalSelection, selectedText } from "./selection.ts";
import { follow } from "./stream.ts";
import { t } from "./text.ts";
import "./style.css";

export type Control =
  "find" | "top" | "bottom" | "pageUp" | "pageDown" | "select" | "copy" | "quote" | "link";
export type ConsoleHandle = { run: (op: Control) => void };
export function Console({
  info,
  taskId,
  reload,
  peek = false,
  activate,
  ref,
}: {
  info: TerminalInfo;
  taskId?: string;
  reload?: () => void;
  peek?: boolean;
  activate?: () => void;
  ref?: Ref<ConsoleHandle>;
}) {
  const client = useClient();
  const { settings } = useSettings();
  const { terminal, shell, files } = client;
  const { colors, fonts } = useAppearance();
  const { terminalId, running, instance, projectDir, shellId, loginAgentId } = info;
  const login = !!loginAgentId;
  const focus = useRef(activate);
  focus.current = activate;
  const host = useRef<HTMLDivElement>(null);
  const screen = useRef<Terminal>(null);
  const find = useRef<HTMLInputElement>(null);
  const resizeNow = useRef<() => void>(undefined);
  const [paste, setPaste] = useState<string>();
  const [target, setTarget] = useState<Destination>();
  const webRoute =
    target && "url" in target
      ? linkRoute(target.url, login ? undefined : taskId, settings.browser.links)
      : undefined;
  const [opening, setOpening] = useState(false);
  const [menu, setMenu] = useState<Anchor>();
  const [query, setQuery] = useState<string>();
  const [missing, setMissing] = useState(false);
  const [selected, setSelected] = useState(false);
  const [away, setAway] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<"lost" | "replaced">();
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();
  const previous = useRef(instance);
  const [changed, setChanged] = useState(false);
  const mac = () => host.current?.closest(".win")?.getAttribute("data-os") === "mac";
  function run(op: Control) {
    const term = screen.current;
    if (!term || login || peek) return;
    setMenu(undefined);
    if (op === "find") {
      setQuery(query ?? "");
      requestAnimationFrame(() => {
        find.current?.focus();
        find.current?.select();
      });
    } else if (op === "select") term.selectAll();
    else if (op === "top") term.scrollToTop();
    else if (op === "bottom") term.scrollToBottom();
    else if (op === "pageUp" || op === "pageDown") term.scrollPages(op === "pageUp" ? -1 : 1);
    else {
      const value = selectedText(term.getSelection());
      if (!value) return toast(t.selectFirst);
      if (op === "copy")
        void navigator.clipboard.writeText(value).then(
          () => toast(t.copied),
          () => toast(t.copyFailed),
        );
      if (op === "quote" && taskId) {
        const result = quoteTerminalSelection(client, taskId, info, value);
        if (result) toast(result);
      }
      if (op === "link") {
        const to = destination(projectDir, value, shellId === "wsl");
        if (to) setTarget(to);
        else toast(t.badLink);
      }
    }
  }
  useImperativeHandle(ref, () => ({ run }));
  const command = useRef(run);
  command.current = run;
  function search(backwards = false) {
    const term = screen.current;
    if (!term || !query) return;
    setMissing(!findInTerminal(term, term.buffer.active, query, backwards));
  }
  function closeFind() {
    setQuery(undefined);
    setMissing(false);
    screen.current?.focus();
  }
  async function open() {
    if (!target || opening) return;
    setOpening(true);
    const term = screen.current;
    try {
      if (webRoute) go(webRoute);
      else if ("url" in target) await shell.openUrl({ url: target.url });
      else if (taskId && !login && shellId !== "wsl") {
        if ("outside" in target) go({ page: "task", taskId, panel: "files" });
        else {
          const { size: _size, ...ticket } = await files.openPreview({
            projectDir,
            path: target.path,
          });
          await files.closePreview(ticket);
          if (screen.current !== term) return;
          openFileAt(taskId, target);
        }
      }
      setTarget(undefined);
    } catch {
      if ("url" in target) toast(t.openFailed);
      else setTarget({ outside: true });
    } finally {
      setOpening(false);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: an explicit retry starts a fresh subscription
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    if (previous.current !== instance) setChanged(true);
    previous.current = instance;
    setPaste(undefined);
    setTarget(undefined);
    setError(undefined);
    setSelected(false);
    setLoaded(false);
    const disabled = peek || !running;
    const activateLink = (event: MouseEvent, text: string) => {
      if (peek || (login ? event.button !== 0 : !linkClick(event, mac()))) return;
      const to = destination(projectDir, text, login || shellId === "wsl");
      if (to) setTarget(to);
    };
    const term = new Terminal({
      allowProposedApi: false,
      windowOptions: {},
      linkHandler: { activate: activateLink },
      disableStdin: disabled,
      cursorInactiveStyle: "block",
      scrollback: 5000,
      fontFamily: fonts.terminal,
      fontSize: fonts.size,
      fontWeight: "400",
      fontWeightBold: "600",
      lineHeight: 1.35,
      minimumContrastRatio: colors.high ? 7 : 4.5,
      theme: colors.terminal,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    screen.current = term;
    term.open(el);
    if (!peek) {
      term.registerLinkProvider({
        provideLinks(line, callback) {
          const links = linksFor(
            term.buffer.active,
            term.cols,
            line,
            projectDir,
            !login && shellId !== "wsl",
          );
          callback(links.map((link) => ({ ...link, activate: activateLink })));
        },
      });
      if (login && !disabled) term.focus();
      if (!login) {
        term.onSelectionChange(() => setSelected(term.hasSelection()));
        term.onScroll(() => setAway(term.buffer.active.viewportY < term.buffer.active.baseY));
      }
    }
    term.textarea?.setAttribute("aria-label", t.input);
    term.textarea?.addEventListener("focus", () => focus.current?.());
    if (disabled) term.textarea?.setAttribute("tabindex", "-1");
    term.attachCustomKeyEventHandler((e) => {
      if (composing(e)) return e.key !== "Enter";
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === "v") return false;
      if (e.key === "Tab" && e.shiftKey) return false;
      if (e.ctrlKey && key === "b") e.stopPropagation();
      if (login || peek || e.type !== "keydown") return true;
      const mod = mac() ? e.metaKey : e.ctrlKey;
      // Preserve the standard editor keys. Ctrl+C with no selection and
      // Ctrl+B stay with the shell. The panel handles configurable bindings.
      const op =
        mod && !e.altKey && !e.shiftKey
          ? key === "a"
            ? "select"
            : key === "c" && term.hasSelection()
              ? "copy"
              : undefined
          : undefined;
      if (op || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (op) command.current(op);
        else setMenu(anchorOf(el));
        return false;
      }
      return true;
    });
    const key = { terminalId, instance };
    term.onData((data) => {
      if (!disabled) void terminal.input({ ...key, data }).catch(() => toast(t.inputError));
    });
    let last = "";
    function resize() {
      const dims = fit.proposeDimensions();
      if (!dims || !el?.isConnected || !el.clientWidth || !el.clientHeight) return;
      const cols = Math.min(1000, Math.max(2, dims.cols));
      const rows = Math.min(1000, Math.max(1, dims.rows));
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || last === `${cols}/${rows}`) return;
      last = `${cols}/${rows}`;
      // xterm clears the selection on a row change, including when the search bar closes.
      const range = !login && cols === term.cols ? term.getSelectionPosition() : undefined;
      const text = range && term.getSelection();
      term.resize(cols, rows);
      if (range && text && range.end.y < term.buffer.active.length) {
        const { start, end } = range;
        term.select(start.x, start.y, (end.y - start.y) * cols + end.x - start.x);
        if (term.getSelection() !== text) term.clearSelection();
      }
      if (!disabled) void terminal.resize({ ...key, cols, rows }).catch(() => toast(t.resizeError));
    }
    // A move between monitors can change a cell's pixel dimensions without
    // changing the CSS size of the container. Refit once xterm remeasures.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(el);
    const cells = term.element?.querySelector(".xterm-screen");
    if (cells) observer.observe(cells);
    resizeNow.current = resize;
    resize();
    const stream = follow(
      terminal,
      { ...key, loginAgentId },
      async (data, reset) => {
        if (reset) {
          term.reset();
          if (running) term.write("\x1b[?47l");
        }
        for (let offset = 0; offset < data.length && screen.current === term; offset += 16384) {
          await new Promise<void>((resolve) =>
            term.write(data.slice(offset, offset + 16384), resolve),
          );
        }
        if (reset && screen.current === term) setLoaded(true);
      },
      (reason) => {
        term.options.disableStdin = true;
        setError(reason);
      },
    );
    const sync = () => stream.sync();
    if (!login && running) window.addEventListener("focus", sync);
    const pasteIntoConsole = (raw: string) => {
      if (disabled || screen.current !== term) return;
      if (login) {
        const code = loginCode(raw);
        if (code === undefined) toast(t.singleLine);
        else if (code) term.paste(code);
        return;
      }
      const value = pasteText(raw);
      if (value.includes("\n")) setPaste(value);
      else if (value) term.paste(value);
    };
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      pasteIntoConsole(e.clipboardData?.getData("text/plain") ?? "");
    };
    const onCopy = (e: ClipboardEvent) => {
      if (!term.hasSelection() || login) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      e.clipboardData?.setData("text/plain", selectedText(term.getSelection()));
    };
    const onContext = async (e: MouseEvent) => {
      if (!e.isTrusted || peek) return;
      if (!login) {
        e.preventDefault();
        e.stopImmediatePropagation();
        focus.current?.();
        setMenu({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
        return;
      }
      if (disabled) return;
      term.focus();
      if (!window.olivercode) e.preventDefault();
      try {
        pasteIntoConsole(await navigator.clipboard.readText());
      } catch {
        if (screen.current === term) toast(t.pasteShortcut);
      }
    };
    el.addEventListener("paste", onPaste, true);
    el.addEventListener("copy", onCopy, true);
    el.addEventListener("contextmenu", onContext, true);
    return () => {
      stream.stop();
      window.removeEventListener("focus", sync);
      observer.disconnect();
      cancelAnimationFrame(frame);
      el.removeEventListener("paste", onPaste, true);
      el.removeEventListener("copy", onCopy, true);
      el.removeEventListener("contextmenu", onContext, true);
      term.dispose();
      resizeNow.current = undefined;
      screen.current = null;
    };
  }, [
    terminal,
    terminalId,
    instance,
    projectDir,
    shellId,
    running,
    login,
    loginAgentId,
    peek,
    toast,
    attempt,
  ]);

  useLayoutEffect(() => {
    const term = screen.current;
    if (!term) return;
    term.options.theme = colors.terminal;
    term.options.minimumContrastRatio = colors.high ? 7 : 4.5;
    term.options.fontFamily = fonts.terminal;
    term.options.fontSize = fonts.size;
    resizeNow.current?.();
  }, [colors.terminal, colors.high, fonts.terminal, fonts.size]);
  return (
    <div className="term-screen">
      {query !== undefined && (
        <div className="term-find">
          <input
            ref={find}
            value={query}
            aria-label={t.find}
            placeholder={t.find}
            onChange={(e) => {
              setQuery(e.target.value);
              setMissing(false);
            }}
            onKeyDown={(e) => {
              if (composing(e.nativeEvent)) return;
              if (e.key === "Enter") search(e.shiftKey);
              if (e.key === "Escape") {
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          {missing && <span role="status">{t.noHit}</span>}
          <IconButton icon="up" size="sm" label={t.previousHit} onClick={() => search(true)} />
          <IconButton icon="cd" size="sm" label={t.nextHit} onClick={() => search()} />
          <IconButton icon="x" size="sm" label={t.closeFind} onClick={closeFind} />
        </div>
      )}
      <div className="tm m" ref={host} />
      {away && !login && !peek && (
        <Button size="sm" className="term-latest" onClick={() => run("bottom")}>
          <Icon name="cd" size="s" />
          {t.bottom}
        </Button>
      )}
      {error ? (
        <div className="term-state">
          {error === "replaced" ? t.replaced : t.replayError}
          <Button size="sm" onClick={reload ?? (() => setAttempt((n) => n + 1))}>
            {t.retry}
          </Button>
        </div>
      ) : !loaded ? (
        <div className="term-state">
          <Spinner />
          {t.loading}
        </div>
      ) : changed ? (
        <div className="term-state">{t.replaced}</div>
      ) : null}
      {!running && !login && (
        <div className="term-state">
          {t.exit} {info.exitCode}
        </div>
      )}
      {menu && !login && (
        <Popover label={t.menu} anchor={menu} width={204} onClose={() => setMenu(undefined)}>
          <MenuItems label={t.menu}>
            {(["copy", "quote", "link", "select", "find"] as const).map((op) => (
              <button
                type="button"
                className="mi"
                key={op}
                disabled={!(selected || op === "select" || op === "find")}
                onClick={() => run(op)}
              >
                <Icon
                  size="s"
                  name={
                    (
                      {
                        copy: "copy",
                        quote: "quote",
                        link: "link",
                        select: "list",
                        find: "search",
                      } as const
                    )[op]
                  }
                />
                {t[op]}
              </button>
            ))}
          </MenuItems>
        </Popover>
      )}
      {target && (
        <Sheet label={t.destination} width={490} onClose={() => !opening && setTarget(undefined)}>
          <h3>{t.destination}</h3>
          {"outside" in target ? (
            <p>{t.outside}</p>
          ) : (
            <div className="path m term-raw" dir="ltr">
              {"url" in target ? (
                target.url
              ) : (
                <>
                  {projectDir}
                  {projectDir.includes("\\") ? "\\" : "/"}
                  {target.path}
                  {target.line ? t.position(target.line, target.column ?? 1) : ""}
                </>
              )}
            </div>
          )}
          <div className="bs">
            <Button disabled={opening} onClick={() => setTarget(undefined)}>
              {t.cancel}
            </Button>
            <Button disabled={opening} kind="primary" onClick={() => void open()}>
              {opening && <Spinner />}
              {"outside" in target
                ? t.chooseFile
                : "url" in target
                  ? webRoute
                    ? "在软件里打开"
                    : t.openUrl
                  : t.openFile}
            </Button>
          </div>
        </Sheet>
      )}
      {paste !== undefined && (
        <Sheet label={t.confirmPaste} width={560} onClose={() => setPaste(undefined)}>
          <h3>{t.confirmPaste}</h3>
          <p>{t.pasteWarning}</p>
          <pre className="path term-paste">{paste}</pre>
          <div className="bs">
            <Button onClick={() => setPaste(undefined)}>{t.cancel}</Button>
            <Button
              kind="primary"
              onClick={() => {
                screen.current?.paste(paste);
                setPaste(undefined);
              }}
            >
              {t.paste}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
