import type { ConfigOption, Settings } from "@olivercode/contracts";
import { choices, selected } from "../composer/model.ts";
import type { ShortcutId } from "./table.ts";

export function configShortcut(
  match: (id: ShortcutId) => boolean,
  options: ConfigOption[],
  config: Settings,
  agents: string[],
  current?: string,
) {
  if (match("prevAgent") || match("nextAgent")) {
    if (agents.length < 2) return;
    const n = current ? agents.indexOf(current) : 0;
    const id = agents[(n + (match("nextAgent") ? 1 : -1) + agents.length) % agents.length];
    if (id) return { agent: id };
    return;
  }
  const jump = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).find((n) => match(`model${n}`));
  const delta = match("effortUp") ? 1 : match("effortDown") ? -1 : 0;
  if (!jump && !delta) return;
  const option = options.find(
    (o) => o.category === (jump ? "model" : "thought_level") && o.type === "select",
  );
  if (option?.type !== "select") return;
  const values = choices(option);
  const active = selected(option, config)?.value;
  const at = values.findIndex((c) => c.value === active);
  if (!jump && at < 0) return;
  const choice = values[jump ? jump - 1 : at + delta];
  if (choice) return { option, value: choice.value };
}
