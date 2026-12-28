import type { ReactNode } from "react";
import { useState } from "react";
import { Button, Icon, Segmented } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover } from "../../kit/overlay.tsx";
import type { Group, SettingRow } from "./catalog.ts";

export const group = (label: string, ...rows: SettingRow[]): Group => ({ label, rows });
export const item = (id: string, content: ReactNode, ...keywords: string[]): SettingRow => ({
  id,
  content,
  text: [id, ...keywords].join(" "),
});
export function row(label: string, value: ReactNode, hint = "", ...keywords: string[]) {
  return item(
    label,
    <div className="sr">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className="v">{value}</span>
    </div>,
    hint,
    ...keywords,
  );
}
export function toggle(
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
  hint = "",
) {
  return item(
    label,
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      className="sr"
      onClick={() => onChange(!checked)}
    >
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className="v" />
      <span className="sw" />
    </button>,
    hint,
  );
}

interface Option<T> {
  key?: string;
  label: string;
  value: T;
  hint?: string;
}
export function Select<T>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Option<T>[];
  onChange: (v: T) => void;
}) {
  const [anchor, setAnchor] = useState<Anchor>();
  return (
    <>
      <Button
        className="settings-select"
        size="sm"
        aria-label={`${label}，${value}`}
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
      >
        <span className="el">{value}</span>
        <Icon name="cd" size="xs" />
      </Button>
      {anchor && (
        <Popover
          label={label}
          anchor={anchor}
          width={270}
          align="end"
          onClose={() => setAnchor(undefined)}
        >
          {options.map((o) => (
            <button
              type="button"
              className="mi settings-option"
              key={o.key ?? o.label}
              onClick={() => {
                setAnchor(undefined);
                onChange(o.value);
              }}
            >
              <span>
                {o.label}
                {o.hint && <small className="k2">{o.hint}</small>}
              </span>
              {o.label === value && (
                <span className="v bl">
                  <Icon name="check" />
                </span>
              )}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

export function choice<T extends string | number>(
  label: string,
  value: T,
  choices: [T, string][],
  onChange: (next: T) => void,
  hint = "",
) {
  const options = choices.map(([value, label]) => ({ value, label }));
  const labels = options.map((o) => o.label);
  const picked = options.find((o) => o.value === value)?.label ?? String(value);
  return row(
    label,
    labels.join("").length > 22 ? (
      <Select label={label} value={picked} options={options} onChange={onChange} />
    ) : (
      <Segmented
        label={label}
        size="sm"
        options={options}
        value={value}
        onChange={(next) => {
          if (next !== value) onChange(next);
        }}
      />
    ),
    hint,
    ...labels,
  );
}
