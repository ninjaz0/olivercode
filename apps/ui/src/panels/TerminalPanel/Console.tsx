import type { TerminalInfo } from "@olivercode/contracts";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { loginCode, loginLinks, loginUrl, pasteText } from "./loginInput.ts";
import { follow } from "./sessions.ts";
import { t } from "./text.ts";
import "./style.css";

function palette(host: HTMLElement) {
  const style = getComputedStyle(host);
  const color = (tag: string) => {
    const el = document.createElement(tag);
    host.append(el);
    const value = getComputedStyle(el).color;
    el.remove();
    return value;
  };
  return {
    background: style.getPropertyValue("--tm").trim(),
    foreground: style.color,
    cursor: style.color,
    brightBlue: color("b"),
    green: color("i"),
    yellow: color("s"),
    brightBlack: color("u"),
    red: color("em"),
  };
}
export function Console({
  info,
  peek = false,
  activate,
}: {
  info: TerminalInfo;
  peek?: boolean;
  activate?: () => void;
}) {
  const { terminal, shell } = useClient();
  const {
    settings: { codeFont, textSize, theme },
  } = useSettings();
  const { terminalId, running } = info;
  const login = !!info.loginAgentId;
  const focus = useRef(activate);
  focus.current = activate;
  const host = useRef<HTMLDivElement>(null);
  const screen = useRef<Terminal>(null);
  const [paste, setPaste] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();
  // biome-ignore lint/correctness/useExhaustiveDependencies: remount xterm for palette changes and explicit replay retries
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    setError(false);
    setLoaded(false);
    const disabled = peek || !running;
    const activateLink = (event: MouseEvent, text: string) => {
      if (!login || event.button !== 0) return;
      const url = loginUrl(text);
      if (url) void shell.openUrl({ url }).catch(() => toast(t.openFailed));
    };
    const term = new Terminal({
      allowProposedApi: false,
      windowOptions: {},
      linkHandler: { activate: activateLink },
      disableStdin: disabled,
      cursorInactiveStyle: "block",
      scrollback: 5000,
      fontFamily: codeFont || getComputedStyle(el).fontFamily,
      fontSize: 12 * { small: 0.93, normal: 1, large: 1.1 }[textSize],
      fontWeight: "400",
      fontWeightBold: "600",
      lineHeight: 1.35,
      minimumContrastRatio: 4.5,
      theme: palette(el),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    screen.current = term;
    term.open(el);
    if (login) {
      term.registerLinkProvider({
        provideLinks(line, callback) {
          const links = loginLinks(term.buffer.active, term.cols, line);
          callback(links.map((link) => ({ ...link, activate: activateLink })));
        },
      });
      if (!disabled) term.focus();
    }
    term.textarea?.setAttribute("aria-label", t.input);
    term.textarea?.addEventListener("focus", () => focus.current?.());
    if (disabled) term.textarea?.setAttribute("tabindex", "-1");
    term.attachCustomKeyEventHandler(
      (e) =>
        !(e.key === "Enter" && e.isComposing) &&
        !(e.key === "Tab" && e.shiftKey) &&
        !((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v"),
    );
    term.onData((data) => {
      if (!disabled) void terminal.input({ terminalId, data }).catch(() => toast(t.inputError));
    });
    let last = "";
    function resize() {
      const dims = fit.proposeDimensions();
      if (!dims || !el?.isConnected || !el.clientWidth || !el.clientHeight) return;
      const cols = Math.min(1000, Math.max(2, dims.cols));
      const rows = Math.min(1000, Math.max(1, dims.rows));
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || last === `${cols}/${rows}`) return;
      last = `${cols}/${rows}`;
      term.resize(cols, rows);
      if (!disabled)
        void terminal.resize({ terminalId, cols, rows }).catch(() => toast(t.resizeError));
    }
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    const off = follow(
      terminal,
      terminalId,
      (data, reset) => {
        if (reset) {
          term.reset();
          // Select the normal screen so xterm initializes the cursor without stealing focus.
          // Replay comes next and can still hide it or enter the alternate screen.
          if (running) term.write("\x1b[?47l");
          setLoaded(true);
        }
        term.write(data);
      },
      () => setError(true),
    );
    const pasteIntoConsole = (raw: string) => {
      if (disabled || screen.current !== term) return;
      if (login) {
        // Never echo a code into the multi-line paste dialog or submit a trailing newline.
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
    const onContext = async (e: MouseEvent) => {
      if (!e.isTrusted || disabled) return;
      term.focus();
      // Leave the desktop's native context menu available even when clipboard reads are denied.
      if (!window.olivercode) e.preventDefault();
      try {
        pasteIntoConsole(await navigator.clipboard.readText());
      } catch {
        if (screen.current === term) toast(t.pasteShortcut);
      }
    };
    el.addEventListener("paste", onPaste, true);
    if (login) el.addEventListener("contextmenu", onContext, true);
    return () => {
      off();
      observer.disconnect();
      el.removeEventListener("paste", onPaste, true);
      el.removeEventListener("contextmenu", onContext, true);
      term.dispose();
      screen.current = null;
    };
  }, [
    terminal,
    terminalId,
    running,
    login,
    shell,
    peek,
    toast,
    codeFont,
    textSize,
    theme,
    attempt,
  ]);
  return (
    <div className="term-screen">
      <div className="tm m" ref={host} />
      {error ? (
        <div className="term-state">
          {t.replayError}
          <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t.retry}
          </Button>
        </div>
      ) : (
        !loaded && (
          <div className="term-state">
            <Spinner />
            {t.loading}
          </div>
        )
      )}
      {!running && !login && (
        <div className="term-state">
          {t.exit} {info.exitCode}
        </div>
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
