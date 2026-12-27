// Base pieces from the approved prototype. Pages use these instead of raw class names.
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx.ts";
import { type IconName, icons } from "./icons.ts";

export function Icon({ name, size }: { name: IconName; size?: "xs" | "s" | "l" }) {
  return (
    <svg
      className={cx("i", size, name === "stop" && "fill", name === "more" && "mo")}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: "primary" | "danger" | "outline";
  size?: "sm" | "lg";
};
export function Button({ kind, size, className, ...rest }: ButtonProps) {
  const look = kind && { primary: "p", danger: "r", outline: "o" }[kind];
  return <button type="button" className={cx("btn", look, size, className)} {...rest} />;
}
// `label` is read aloud and shown on hover, so every icon button has a name.
export function IconButton({
  icon,
  label,
  size,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: "sm" }) {
  return (
    <button
      type="button"
      className={cx("ib", size, className)}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  size,
  wide,
  label,
}: {
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
  size?: "sm";
  wide?: boolean;
  label: string;
}) {
  return (
    <fieldset className={cx("seg", size, wide && "w")} aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          aria-label={o.title}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}
export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="sw"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    />
  );
}
export const Spinner = () => <span className="spin" aria-hidden="true" />;
export const Done = () => (
  <span className="ok" aria-hidden="true">
    <Icon name="check" />
  </span>
);
export const Failed = () => (
  <span className="bad" aria-hidden="true">
    <Icon name="x" />
  </span>
);
export const Waiting = () => <span className="pt" aria-hidden="true" />;
export function Meter({ percent, low, width }: { percent: number; low?: boolean; width?: number }) {
  return (
    <span className={cx("bar", low && "lo")} style={{ width }}>
      <i style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </span>
  );
}
export function LineCount({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return (
    <span className="pm">
      {added > 0 && <i>+{added}</i>}
      {removed > 0 && <u>−{removed}</u>}
    </span>
  );
}
export const Key = ({ children }: { children: ReactNode }) => (
  <span className="kbd">{children}</span>
);
export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="none">{children}</div>
);
