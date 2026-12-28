import { useRef, useState } from "react";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import type { usePreferences } from "../useAction.ts";
import { words as t } from "./text.ts";
export type Prefs = ReturnType<typeof usePreferences>;
export function PickFile({
  label = t.file,
  accept,
  onPick,
  error,
}: {
  label?: string;
  accept: string;
  onPick: (file: File) => Promise<void>;
  error: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        accept={accept}
        aria-label={label}
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file || busy) return;
          setBusy(true);
          try {
            await onPick(file);
          } catch {
            toast(error);
          } finally {
            setBusy(false);
          }
        }}
      />
      <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>
        {busy && <Spinner />}
        {label}
      </Button>
    </>
  );
}
export function Slider({
  label,
  value,
  save,
}: {
  label: string;
  value: number;
  save: (next: number) => void;
}) {
  const [draft, set] = useState<number>();
  const finish = () => {
    if (draft !== undefined && draft !== value) save(draft);
    set(undefined);
  };
  return (
    <>
      <input
        type="range"
        aria-label={label}
        value={draft ?? value}
        min={0}
        max={100}
        onChange={(e) => set(e.currentTarget.valueAsNumber)}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
        onPointerCancel={() => set(undefined)}
      />
      <span className="n look-percent">{draft ?? value}%</span>
    </>
  );
}
