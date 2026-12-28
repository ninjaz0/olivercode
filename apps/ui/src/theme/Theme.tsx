import { type Mode, palette, preset, readable } from "@olivercode/appearance";
import { assetId } from "@olivercode/contracts";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import {
  forgetResources,
  initialResources,
  newTheme,
  type Resources,
  readResources,
} from "./assets.ts";
import { fontsFor } from "./fonts.ts";
import { useAdvanced } from "./useAdvanced.ts";
import "./theme.css";

export function useTheme(dark: boolean) {
  const client = useClient();
  const { settings } = useSettings();
  const a = settings.appearance;
  const [assets, setAssets] = useState<Resources>(() => initialResources(client));
  const [more, setMore] = useState(() => matchMedia("(prefers-contrast: more)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-contrast: more)");
    const change = () => setMore(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const ids = JSON.stringify([
    a?.light,
    a?.dark,
    a?.library,
    a?.previous,
    a?.picture,
    a?.css,
    a?.advancedCss,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new resource references require I/O
  useEffect(() => {
    let current = true;
    if (a)
      void readResources(client, a, assets).then((result) => {
        if (current) setAssets(result);
      });
    return () => {
      current = false;
    };
  }, [client, ids]);
  useEffect(() => {
    forgetResources(client);
    const frame = requestAnimationFrame(
      () => void client.shell.appearanceReady({}).catch(() => {}),
    );
    return () => cancelAnimationFrame(frame);
  }, [client]);
  const mode: Mode = dark ? "dark" : "light";
  const colors = useMemo(() => {
    const id = a?.[mode] ?? "default";
    const saved =
      assets.themes.get(id) ?? (assets.missing.includes(id) ? undefined : newTheme(client, id));
    const builtin = assetId.safeParse(id).success ? "default" : id;
    const custom = saved?.mode === mode ? saved : undefined;
    const theme = custom ?? preset(builtin, mode);
    return {
      theme,
      ...palette(theme, more ? { ...a, contrast: "high" } : a, custom ? undefined : builtin),
    };
  }, [a, assets, mode, more, client]);
  useAdvanced(assets, colors.high);
  const fonts = fontsFor(settings);
  useLayoutEffect(() => {
    document.documentElement.style.backgroundColor = colors.canvas;
    document.documentElement.style.colorScheme = mode;
  }, [colors.canvas, mode]);
  const custom =
    settings.cssEnabled && a?.styleMode !== "advanced" && assets.css && a?.css === assets.css.id
      ? { ...assets.css.values }
      : {};
  for (const [key, value] of Object.entries(custom)) {
    if (key.endsWith("background-color"))
      custom[key] = readable(value, colors.ink, colors.high ? 7 : 4.5);
  }
  const picture =
    assets.picture && assets.picture.id === a?.picture ? assets.picture.data : undefined;
  const vars = {
    ...colors.vars,
    ...fonts.vars,
    ...custom,
    "--picture": picture ? `url("${picture}")` : "none",
    "--picture-fit": a?.fit ?? "cover",
    "--picture-veil": `${(1 - colors.amount) * 100}%`,
    "--chat-width":
      a?.chatWidth === "wide" ? "1040px" : a?.chatWidth === "narrow" ? "580px" : "760px",
    "--glass": `${a?.transparency === "off" || colors.high ? "100" : a?.transparency === "less" ? "98" : "95"}%`,
  };
  return { assets, mode, colors, fonts, vars };
}
export const ThemeContext = createContext<ReturnType<typeof useTheme> | null>(null);
export function useAppearance() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("missing_theme");
  return theme;
}
