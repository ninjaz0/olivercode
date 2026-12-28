import type { AgentStatus, ConfigOption, Settings } from "@olivercode/contracts";
import { acpFactory } from "../acp.ts";
import type { Launch } from "../config.ts";
import {
  type Agent,
  AgentError,
  type AgentFactory,
  type AgentSink,
  checkSettings,
  initialStatus,
} from "../port.ts";
import { protectOutput, redact } from "./redaction.ts";

interface Instance {
  revision?: string;
  custom: boolean;
  defaultModelId?: string;
  secrets: string[];
  beforeStart: () => void | Promise<void>;
  display: (options: ConfigOption[], initial: boolean) => ConfigOption[];
  report: (models: AgentStatus["models"], cwd: string, at: number) => void;
}

// Bind the vendor's opaque ID to both the instance and the login generation.
// Old unqualified IDs are accepted only before the first identity change.
export function sessionScope(id: string, revision?: string) {
  const prefix = `oc1:${id}:${revision ?? "original"}:`;
  return {
    wrap: (session: string) => prefix + session,
    unwrap(session: string) {
      if (session.startsWith(prefix) && session.length > prefix.length)
        return session.slice(prefix.length);
      if (!revision && !session.startsWith("oc1:")) return session;
      throw new AgentError("login_required");
    },
  };
}

export function instanceFactory(launch: Launch, instance: Instance): AgentFactory {
  const build = acpFactory(launch);
  const scope = sessionScope(launch.id, instance.revision);
  const create = (
    cwd: string,
    emit: AgentSink,
    options?: { suggestions?: boolean },
    factory: AgentFactory = build,
  ): Agent => {
    let closed = false;
    let client: Agent;
    let opening: Promise<void> | undefined;
    const started = Date.now();
    const output = protectOutput(emit, instance.secrets);
    let attached = false;
    let discovered: ConfigOption[] = [];
    let observed: string | undefined;
    const open = async () => {
      await instance.beforeStart();
      if (closed) throw new AgentError("cancelled");
      client = factory(
        cwd,
        (event, draining) => {
          if (event.type === "config") {
            discovered = event.configOptions;
            event = { ...event, configOptions: instance.display(discovered, false) };
          }
          if (event.type === "child_updated") {
            event = {
              ...event,
              child: { ...event.child, sessionId: scope.wrap(event.child.sessionId) },
            };
          }
          output(event, draining);
        },
        options,
      );
    };
    const filter = (settings: Settings) => {
      if (discovered.length) checkSettings(instance.display(discovered, false), settings);
    };
    const wrap = (id: string) => {
      attached = true;
      if (instance.secrets.some((s) => s && (id === s || (s.length >= 4 && id.includes(s)))))
        throw new AgentError("agent_failed");
      return scope.wrap(id);
    };
    return {
      async status() {
        opening ??= open();
        await opening;
        const raw = await client.status();
        discovered = raw.configOptions;
        const data = redact(raw, instance.secrets);
        data.agentId = launch.id;
        const models = data.models.filter((m) => !launch.extraModels?.includes(m.id));
        const key = JSON.stringify(models);
        if (observed !== key) {
          observed = key;
          instance.report(models, cwd, started);
        }
        data.configOptions = instance.display(data.configOptions, !attached);
        const model = data.configOptions.find((o) => o.category === "model" && o.type === "select");
        if (model?.type === "select")
          data.models = model.options.flatMap((o) =>
            typeof o.value === "string"
              ? [{ id: o.value, name: o.name }]
              : Array.isArray(o.options)
                ? o.options.flatMap((c) =>
                    c &&
                    typeof c === "object" &&
                    !Array.isArray(c) &&
                    typeof c.value === "string" &&
                    typeof c.name === "string"
                      ? [{ id: c.value, name: c.name }]
                      : [],
                  )
                : [],
          );
        if (instance.custom) {
          // A custom process is not an authority on its own enforcement. Only
          // trust the ACP exchange we just made, never proprietary extensions.
          const { authStatus, quota } = data.capabilities;
          data.capabilities = {
            ...initialStatus(launch.id).capabilities,
            authStatus: data.login !== "unknown" && authStatus,
            quota: false,
          };
          if (quota && (await client.quota()).kind === "known") data.capabilities.quota = true;
          data.loginMethods = [];
        }
        return data;
      },
      async newSession(settings = {}, mode) {
        filter(settings);
        const id = wrap(await client.newSession(settings, mode));
        const key = discovered.find((o) => o.category === "model")?.id;
        if (instance.defaultModelId && (!key || !Object.hasOwn(settings, key)))
          await client.setModel(instance.defaultModelId);
        return id;
      },
      async resume(id, mode) {
        if (instance.custom) throw new AgentError("unsupported");
        return wrap(await client.resume(scope.unwrap(id), mode));
      },
      async fork(id, cursor, mode) {
        if (instance.custom) throw new AgentError("unsupported");
        return wrap(await client.fork(scope.unwrap(id), cursor, mode));
      },
      async setConfig(settings) {
        filter(settings);
        await client.setConfig(settings);
      },
      async setModel(id) {
        const key = discovered.find((o) => o.category === "model")?.id;
        if (key) filter({ [key]: id });
        await client.setModel(id);
      },
      async login(method) {
        if (instance.custom) throw new AgentError("unsupported");
        await client.login(method);
      },
      async logout() {
        if (instance.custom) throw new AgentError("unsupported");
        await client.logout();
      },
      bindTools:
        !instance.custom && factory === build
          ? (binding) => client.bindTools?.(binding)
          : undefined,
      prompt: (text, attachments) => client.prompt(text, attachments),
      async steer(text, attachments) {
        if (instance.custom) throw new AgentError("unsupported");
        await client.steer(text, attachments);
      },
      review: (approval) => client.review(approval),
      approve: (request, option) => client.approve(request, option),
      cancelPermission: (id) => client.cancelPermission(id),
      answer: (id, answer, attachments) => client.answer(id, answer, attachments),
      quota: async () => redact(await client.quota(), instance.secrets),
      async stop() {
        if (!client) closed = true;
        await client?.stop();
      },
      async close() {
        closed = true;
        await client?.close();
      },
    };
  };
  const textOnly = !instance.custom && build.textOnly;
  // Older built-in sessions and grants carry no generation until the first login change.
  const identity = instance.custom ? undefined : build.grantIdentity;
  return Object.assign(create, {
    label: build.label,
    modes: build.modes,
    nativeSuggestions: !instance.custom && build.nativeSuggestions,
    // Scope both ends of a persistent grant to this account's login generation.
    grantIdentity: instance.revision && identity ? scope.wrap(identity) : identity,
    textOnly: textOnly
      ? (cwd: string, emit: AgentSink) => create(cwd, emit, undefined, textOnly)
      : undefined,
  });
}
