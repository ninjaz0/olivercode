import type { CaptureSettings } from "@olivercode/contracts";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../kit/basic.tsx";
import { useToast } from "../kit/overlay.tsx";
import { choice, group, row, toggle } from "../pages/settings/Controls.tsx";
import { words } from "../pages/settings/look/text.ts";
import type { usePreferences } from "../pages/settings/useAction.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { shot as t } from "./text.ts";

// Test delivery from the desktop without starting a capture or recording any key.
function CheckChord() {
  const keys = useKeys();
  const toast = useToast();
  const [waiting, wait] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timeout = window.setTimeout(() => {
      wait(false);
      toast(t.missed);
    }, 6500);
    return () => window.clearTimeout(timeout);
  }, [waiting, toast]);
  if (!keys.map.capture) return null;
  return (
    <Button
      size="sm"
      onBlur={() => wait(false)}
      onClick={(e) => {
        e.currentTarget.focus();
        wait(!waiting);
      }}
      onKeyDown={(e) => {
        if (!waiting || e.key === "Tab" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") wait(false);
        if (keys.match(e.nativeEvent, "capture")) {
          wait(false);
          toast(t.received);
        }
      }}
    >
      {waiting ? t.waitingKey : t.check}
    </Button>
  );
}

export function captureGroup(
  prefs: CaptureSettings,
  save: ReturnType<typeof usePreferences>["save"],
  shortcut: ReactNode,
) {
  const change = (patch: Partial<CaptureSettings>) =>
    void save({ capture: { ...prefs, ...patch } });
  const search = (setting: ReturnType<typeof toggle>, keywords: string) => ({
    ...setting,
    text: `${setting.text} ${keywords}`,
  });
  return group(
    t.group,
    search(
      toggle(t.enabled, prefs.enabled, (enabled) => change({ enabled })),
      t.keywords,
    ),
    row(
      t.chord,
      <>
        {shortcut}
        <CheckChord />
      </>,
      "",
      "截图按键 检查按键 设置截图按键 预览按键 Hyprland Niri",
    ),
    search(
      toggle(t.includeText, prefs.includeText, (includeText) => change({ includeText })),
      "OCR 识别文字 文字说明",
    ),
    search(
      choice<CaptureSettings["twice"]>(
        t.twice,
        prefs.twice,
        [
          ["off", t.off],
          ["Shift", "Shift"],
          ["Control", "Ctrl"],
          ["Alt", "Alt"],
        ],
        (twice) => change({ twice }),
      ),
      "快捷键 辅助键 按键 Shift Ctrl Alt",
    ),
    search(
      toggle(t.sound, prefs.sound, (sound) => change({ sound })),
      "截图声音",
    ),
    search(
      choice<CaptureSettings["tone"]>(
        t.tone,
        prefs.tone,
        [
          ["tap", words.tap],
          ["drop", words.drop],
          ["bell", words.bell],
        ],
        (tone) => change({ tone }),
      ),
      "清铃 水滴 轻敲 提示音",
    ),
    search(
      toggle(t.flash, prefs.flash, (flash) => change({ flash })),
      "闪光",
    ),
    toggle(t.animate, prefs.animate, (animate) => change({ animate })),
  );
}
