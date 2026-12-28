import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { BrowserApi, type Handlers, ServiceError } from "@olivercode/contracts";
import { type Session, session } from "electron";
import { atomic, readJson } from "../storage.ts";

type Owner = {
  taskId?: string;
  id: string;
  identity: string;
  privateGroup?: string;
  testing?: string;
};
const schema = BrowserApi.methods.previewProfiles.output;
const key = (t: Owner) =>
  t.testing
    ? `test/${t.testing}`
    : !t.taskId || t.identity === "private"
      ? `private/${t.privateGroup ?? t.id}`
      : t.identity === "task"
        ? `task/${t.taskId}`
        : `user/${t.identity}`;

export function profiles(
  root: string | undefined,
  real: boolean,
  secure: (s: Session, testing?: string) => void,
) {
  const file = root && join(root, real ? "profiles.json" : "profiles-demo.json");
  const partitions = new Map<string, Session>();
  const clearing = new Set<string>();
  let items = schema.parse({ items: [], current: "task" });
  let serial = Promise.resolve();
  let loaded = false;
  async function read() {
    if (!loaded && file) items = await readJson(file, schema, items);
    loaded = true;
    return items;
  }
  function run<T>(job: () => Promise<T>) {
    const result = serial.then(job);
    serial = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  function validate(identity: string) {
    if (!["private", "task"].includes(identity) && !items.items.some((p) => p.id === identity))
      throw new ServiceError("profile_missing");
    return identity;
  }
  function get(t: Owner) {
    const id = key(t);
    if (clearing.has(id)) throw new ServiceError("busy");
    const existing = partitions.get(id);
    if (existing) return existing;
    const persistent = id.startsWith("user/");
    if (persistent) validate(t.identity);
    const store = session.fromPartition(
      persistent ? `persist:oc-${real ? "web" : "demo"}-${t.identity}` : `oc-${randomUUID()}`,
      { cache: persistent },
    );
    secure(store, t.testing);
    partitions.set(id, store);
    return store;
  }
  async function erase(s: Session) {
    await s.closeAllConnections();
    await Promise.all([s.clearData(), s.clearCache(), s.clearAuthCache()]);
  }
  function release(t: Owner, others: Iterable<Owner>) {
    const id = key(t);
    if (id.startsWith("user/") || clearing.has(id) || [...others].some((p) => key(p) === id))
      return;
    const s = partitions.get(id);
    partitions.delete(id);
    if (s) void erase(s).catch(() => {});
  }
  function methods<T extends Owner>(tabs: Map<string, T>, close: (t: T) => void) {
    return {
      previewProfiles: () => run(read),
      previewProfile: (input) =>
        run(async () => {
          await read();
          const next = structuredClone(items);
          if (input.action === "create") {
            const name = input.name.normalize("NFKC").trim();
            if (
              !name ||
              next.items.length >= 12 ||
              ["临时身份", "任务临时身份", "隐私标签", ...next.items.map((p) => p.name)].some(
                (n) => n.toLowerCase() === name.toLowerCase(),
              )
            )
              throw new ServiceError("profile_duplicate");
            next.items.push({ name, id: randomUUID() });
          } else {
            const identity = validate(input.identity);
            if (input.action === "default") next.current = identity;
            else {
              const owner = input.previewId
                ? tabs.get(input.previewId)
                : { identity, id: "", taskId: "profile" };
              if (
                !owner ||
                owner.identity !== identity ||
                (!owner.id && ["private", "task"].includes(identity))
              )
                throw new ServiceError("profile_missing");
              const id = key(owner);
              const s = get(owner);
              if (input.action === "cache") await s.clearCache();
              else {
                clearing.add(id);
                try {
                  for (const tab of tabs.values()) if (key(tab) === id) close(tab);
                  await erase(s);
                  if (input.action === "remove") {
                    partitions.delete(id);
                    next.items = next.items.filter((p) => p.id !== identity);
                    if (next.current === identity) next.current = "task";
                  }
                } finally {
                  if (!id.startsWith("user/")) partitions.delete(id);
                  clearing.delete(id);
                }
              }
            }
          }
          schema.parse(next);
          if (file) await atomic(file, JSON.stringify(next));
          items = next;
          return items;
        }),
    } satisfies Pick<Handlers<typeof BrowserApi>, "previewProfiles" | "previewProfile">;
  }
  return {
    get,
    release,
    methods,
    validate,
    default: () => validate(items.current),
    drain: () => serial,
  };
}
