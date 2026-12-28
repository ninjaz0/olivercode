import type { ConnectChange, ConnectSwitch } from "@olivercode/contracts";
import { Toggle } from "../../../kit/basic.tsx";
import { Select } from "../Controls.tsx";
import type { Manage } from "./model.ts";
import { switches } from "./text.ts";
export function Switch({
  label,
  value,
  target,
  manage,
}: {
  label: string;
  value: { enabled: boolean; choice: ConnectSwitch };
  target: ConnectChange["target"];
  manage: Manage;
}) {
  const { context, change } = manage;
  const effective = switches[value.enabled ? "on" : "off"];
  if (!context.projectDir)
    return (
      <Toggle
        label={label}
        checked={value.enabled}
        onChange={(v) => void change(target, v ? "on" : "off")}
      />
    );
  return (
    <Select
      label={label}
      value={
        value.choice === "inherit" ? `${switches.inherit} · ${effective}` : switches[value.choice]
      }
      options={(["inherit", "on", "off"] as const).map((choice) => ({
        label: switches[choice],
        value: choice,
      }))}
      onChange={(v) => void change(target, v)}
    />
  );
}
