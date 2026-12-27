import type { ToolCategory, ToolManifest } from "@olivercode/contracts";
import { useRef, useState } from "react";
import { Icon } from "../../kit/basic.tsx";
import { type IconName, icons } from "../../kit/icons.ts";
import { useToast } from "../../kit/overlay.tsx";
import { errorText } from "./text.ts";

export const symbols = {
  office: "file",
  web: "web",
  image: "img",
  writing: "pen",
  code: "term",
} satisfies Record<ToolCategory, IconName>;
export function badgeIcon(name: string, fallback: IconName): IconName {
  return Object.hasOwn(icons, name) ? (name as IconName) : fallback;
}
export function Badge({
  manifest,
  large,
}: {
  manifest: Pick<ToolManifest, "category" | "icon">;
  large?: boolean;
}) {
  return (
    <span className={large ? "tic lg" : "tic"} data-category={manifest.category}>
      <Icon
        name={badgeIcon(manifest.icon, symbols[manifest.category])}
        size={large ? "l" : undefined}
      />
    </span>
  );
}
export function options<T extends string>(labels: Record<T, string>) {
  return (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
}
export function sizeLabel(bytes: number) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.ceil(bytes / 1024)} KB`
      : `${bytes} B`;
}
export function useOperation() {
  const toast = useToast();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>, fallback?: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast(errorText(error, fallback));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}
