import type { ForgeScope } from "@olivercode/contracts";
import { cloneElement, type ReactElement, useId } from "react";
import { go } from "../../../app/route.ts";
import { Button, Empty, Icon, Segmented, Spinner } from "../../../kit/basic.tsx";
import { text } from "../text.ts";
import { w } from "./text.ts";

export function AutoTabs({ flows = false }: { flows?: boolean }) {
  return (
    <Segmented
      label={w.auto}
      size="sm"
      value={flows ? "flows" : "jobs"}
      options={[
        { value: "jobs", label: text.title },
        { value: "flows", label: w.page },
      ]}
      onChange={(value) => go({ page: "auto", flows: value === "flows" })}
    />
  );
}
export function Loading({ error, retry }: { error: boolean; retry: () => void }) {
  return (
    <Empty>
      {error ? (
        <>
          <p role="alert">{w.loadError}</p>
          <Button onClick={retry}>{w.again}</Button>
        </>
      ) : (
        <>
          <Spinner /> {w.loading}
        </>
      )}
    </Empty>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="fl-field">
      <label htmlFor={id} className="t12 k2">
        {label}
      </label>
      {cloneElement(children, { id })}
    </div>
  );
}
export function Menu<T extends string>({
  label,
  value,
  items,
  onChange,
  disabled,
  id,
}: {
  id?: string;
  label: string;
  value: T;
  items: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <label className="btn sm fl-select">
      <span className="el">{items.find((i) => i.value === value)?.label ?? label}</span>
      <Icon name="cd" size="xs" />
      <select
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {!items.some((i) => i.value === value) && (
          <option disabled value={value}>
            {label}
          </option>
        )}
        {items.map((i) => (
          <option key={i.value} value={i.value}>
            {i.label}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Repository({
  value,
  onChange,
}: {
  value: ForgeScope;
  onChange: (scope: ForgeScope) => void;
}) {
  return (
    <div className="fl-inline">
      {(["host", "owner", "name", "account"] as const).map((key) => (
        <Field key={key} label={key === "name" ? w.repo : w[key]}>
          <input
            className="fld sm"
            value={key === "account" ? value.account : value.repo[key]}
            onChange={(e) =>
              onChange(
                key === "account"
                  ? { ...value, account: e.target.value }
                  : { ...value, repo: { ...value.repo, [key]: e.target.value } },
              )
            }
          />
        </Field>
      ))}
    </div>
  );
}
