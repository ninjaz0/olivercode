import type {
  ConnectChange,
  ConnectContext,
  ConnectServer,
  ConnectSwitch,
  Task,
} from "@olivercode/contracts";
import { fail, valuesFor } from "./config.ts";
import {
  done,
  lookup,
  type Methods,
  publicTool,
  type Server,
  type State,
  type Store,
} from "./store.ts";

export interface Context extends ConnectContext {
  workDir?: string;
  commands?: Task["commands"];
  injectable?: boolean;
}
export type Resolve = (context: ConnectContext) => Promise<Context>;

export const builtins = [
  "delegate",
  "stop",
  "answer",
  "status",
  "history",
  "agents",
  "request_secret",
  "html_render",
  "app",
  "browser",
  "device_list",
  "device_open",
  "device_screenshot",
  "device_act",
  "device_close",
] as const;
const normalize = (word: string) => word.normalize("NFKC").toLowerCase();
function pathKey(dir: string) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(dir)
    ? dir.replaceAll("/", "\\").toLowerCase().replace(/\\+$/, "")
    : dir;
}
// The task id is scoped to the original project, never its temporary working copy.
function keys({ projectDir, taskId }: ConnectContext, target: ConnectChange["target"]) {
  const subject =
    target.kind === "server"
      ? ["server", target.serverId, target.tool]
      : [target.kind, normalize(target.name)];
  const result = [JSON.stringify(subject)];
  if (taskId && !projectDir) fail("untrusted_project");
  if (projectDir) {
    const path = pathKey(projectDir);
    result.push(JSON.stringify([...subject, path]));
    if (taskId) result.push(JSON.stringify([...subject, path, taskId]));
  }
  return result;
}
export function setting(state: State, context: ConnectContext, target: ConnectChange["target"]) {
  const chain = keys(context, target);
  const own = state.rules[chain.at(-1) ?? ""];
  const choice: ConnectSwitch = own === undefined ? "inherit" : own ? "on" : "off";
  const inherited = chain.map((k) => state.rules[k]).findLast((v) => v !== undefined);
  return { choice, enabled: inherited ?? (target.kind !== "server" || !!target.tool) };
}

export function scoped(state: State, context: ConnectContext, s: Server) {
  const target = { kind: "server" as const, serverId: s.serverId, version: s.version };
  const row = setting(state, context, target);
  return {
    ...target,
    ...row,
    enabled: row.enabled && !!s.catalog?.length && !s.changed,
    tools: (s.catalog ?? []).map((t) => ({
      ...publicTool(t),
      ...setting(state, context, { ...target, tool: t.name }),
    })),
  };
}

export function switches(
  db: Store,
  resolve: Resolve,
  login: (s: Server) => ConnectServer["login"],
  invalidate: (id: string) => void,
) {
  const status: Methods["status"] = async (input) => {
    const context = await resolve(input);
    const state = db.present();
    const servers: ConnectServer[] = [];
    for (const s of state.servers) {
      const { kind: _, ...view } = scoped(state, context, s);
      let storage: ConnectServer["storage"] =
        s.values?.storage ?? s.auth?.storage ?? s.registration?.storage ?? "none";
      if (s.auth?.storage === "memory" || s.registration?.storage === "memory") storage = "memory";
      try {
        valuesFor(db.machine, s.draft, await db.values(s));
      } catch {
        storage = "missing";
      }
      let signIn = login(s);
      if (s.auth)
        try {
          await db.get(s.serverId, s.auth);
          if (s.registration) await db.get(s.serverId, s.registration);
        } catch {
          storage = "missing";
          if (signIn === "signedIn" || signIn === "expired") signIn = "required";
        }
      const config =
        s.draft.target.kind === "url" ? (s.draft.target.oauth ?? s.provider) : undefined;
      servers.push({
        loginSite: config ? new URL(config.authorize).origin : undefined,
        needsClient: s.needsClient,
        ...view,
        storage,
        skipped: s.skipped,
        login: signIn,
        draft: s.draft,
        changed: s.changed,
      });
    }
    return {
      servers,
      preferences: state.preferences,
      injectable: context.injectable,
      builtins: builtins.map((name) => ({
        name,
        ...setting(state, context, { kind: "builtin", name }),
      })),
    };
  };
  const change: Methods["change"] = async ({ context: input, choice, target }) => {
    const context = await resolve(input);
    await db.write((state) => {
      if (target.kind === "server") {
        const server = lookup(state, target);
        if (
          (target.tool && !server.catalog?.some((t) => t.name === target.tool)) ||
          (choice === "on" && (!server.catalog?.length || server.changed))
        )
          fail("connect_review");
      }
      if (target.kind === "builtin" && !builtins.some((name) => name === target.name)) fail();
      const key = keys(context, target).at(-1) ?? fail();
      if (choice === "inherit") delete state.rules[key];
      else state.rules[key] = choice === "on";
    });
    if (target.kind === "server") invalidate(target.serverId);
    return done;
  };
  const preferences: Methods["preferences"] = async (input) => {
    await db.write((state) => {
      state.preferences = input;
    });
    return done;
  };
  return { status, change, preferences };
}
