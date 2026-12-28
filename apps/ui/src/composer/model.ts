import type {
  AppClient,
  Command,
  ConfigOption,
  EnginePort,
  Quota,
  Receipt,
  Settings,
} from "@olivercode/contracts";

type Payload<T> = T extends unknown ? Omit<T, "commandId"> : never;
export type Action = Payload<Command>;
export async function issue(
  engine: EnginePort,
  action: Action,
  commandId: string = crypto.randomUUID(),
): Promise<Receipt> {
  const r = await engine.request({ ...action, commandId });
  if (r.type !== "receipt" || r.commandId !== commandId) throw new Error("invalid_response");
  if (r.status === "failed" || r.status === "interrupted") throw new Error(r.error ?? r.status);
  if (
    r.status === "conflict" &&
    ["create", "send", "answer", "approve", "enqueue", "edit_queued", "set_goal"].includes(
      action.type,
    )
  )
    throw new Error(r.error ?? "changed");
  return r;
}
export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
export function agentIcon(id: string) {
  switch (id) {
    case "codex":
    case "claude":
    case "trae":
    case "buddy":
      return id;
    case "antigravity":
    case "anti":
      return "anti";
    default:
      return "spark";
  }
}
export function percent(quota: Quota) {
  if (quota.kind === "known") {
    const value = quota.pools[0]?.meters[0]?.usedPercent;
    if (value != null) return Math.min(100, Math.max(0, Math.round(value)));
  }
}
export type Select = Extract<ConfigOption, { type: "select" }>;
type Group = Extract<Select["options"][number], { group: string }>;
function isGroup(item: Select["options"][number]): item is Group {
  return (
    typeof item.group === "string" && Array.isArray(item.options) && !Object.hasOwn(item, "value")
  );
}
export function choices(option: Select) {
  return option.options.flatMap((item) =>
    isGroup(item)
      ? item.options.map((o) => ({ value: o.value, name: o.name, group: item.name }))
      : [{ value: item.value, name: item.name, group: "" }],
  );
}
export function selected(option: Select, settings: Settings) {
  const values = choices(option);
  return (
    values.find((c) => c.value === settings[option.id]) ??
    values.find((c) => c.value === option.currentValue)
  );
}
export function validSettings(options: ConfigOption[], settings: Settings): Settings {
  return Object.fromEntries(
    options.flatMap<[string, string | boolean]>((o) => {
      const value = settings[o.id];
      return (o.type === "boolean"
        ? typeof value === "boolean"
        : choices(o).some((c) => c.value === value)) && value !== undefined
        ? [[o.id, value]]
        : [];
    }),
  );
}
export function isComposing(event: { isComposing: boolean; keyCode: number }) {
  return event.isComposing || event.keyCode === 229;
}
export function mockScene(client: AppClient) {
  const engine = client.engine;
  return "scene" in engine && typeof engine.scene === "string" ? engine.scene : undefined;
}
const opened = new WeakSet<AppClient>();
export function firstMockMenu(client: AppClient) {
  if (opened.has(client)) return false;
  opened.add(client);
  return true;
}
export function triggerAt(text: string, cursor: number) {
  const start = text.slice(0, cursor);
  const m = /(?:^|\s)([@/$:#])([^@/\s]*)$/u.exec(start);
  if (!m || m[2] === undefined || (m[1] === "/" && start.trimStart()[0] !== "/")) return;
  return { symbol: m[1], query: m[2], from: cursor - m[2].length - 1, to: cursor };
}
const inFlight = new WeakMap<EnginePort, Set<string>>();
// React's disabled state is painted later. A second click or keypress can arrive first.
export async function once(engine: EnginePort, key: string, action: () => Promise<void>) {
  let keys = inFlight.get(engine);
  if (!keys) {
    keys = new Set();
    inFlight.set(engine, keys);
  }
  if (keys.has(key)) return;
  keys.add(key);
  try {
    await action();
  } finally {
    keys.delete(key);
  }
}
