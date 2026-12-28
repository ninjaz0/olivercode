import type { AgentStatus, ConfigOption, Settings } from "@olivercode/contracts";
import { networkSecrets } from "../../../launcher/proxy.ts";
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
import { piFactory } from "./pi-rpc.ts";
import { protectOutput, redact } from "./redaction.ts";
import { sessionScope } from "./session.ts";

interface Instance {
  boundary?: string;
  revision?: string;
  custom: boolean;
  defaultModelId?: string;
  fallbackModelId?: string;
  secrets: string[];
  beforeStart: () => void | Promise<void>;
  display: (options: ConfigOption[], initial: boolean) => ConfigOption[];
  report: (models: AgentStatus["models"], cwd: string, at: number) => void;
}

export { sessionScope } from "./session.ts";

export function instanceFactory(launch: Launch, instance: Instance): AgentFactory {
  instance = { ...instance, secrets: [...instance.secrets, ...networkSecrets()] };
  const build = launch.driverId === "pi" ? piFactory(launch) : acpFactory(launch);

  const create = (
    cwd: string,
    emit: AgentSink,
    options?: { suggestions?: boolean },
    factory: AgentFactory = build,
  ): Agent => {
    let closed = false;
    let client: Agent;
    let approved: string | undefined;
    const scope = () =>
      sessionScope(
        launch.id,
        instance.revision,
        instance.custom ? undefined : client.accountDigest?.(),
        instance.boundary,
      );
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
              child: { ...event.child, sessionId: scope().wrap(event.child.sessionId) },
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
      return scope().wrap(id);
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
      checkSession(id, approval) {
        const current = scope().challenge(id);
        if (current && current !== approval) return current;
        approved = approval;
      },
      async newSession(settings = {}, mode) {
        filter(settings);
        const id = wrap(await client.newSession(settings, mode));
        const key = discovered.find((o) => o.category === "model")?.id;
        if (instance.defaultModelId && (!key || !Object.hasOwn(settings, key))) {
          let model = instance.defaultModelId;
          if (key && instance.fallbackModelId) {
            const options = instance.display(discovered, false);
            try {
              checkSettings(options, { [key]: model });
            } catch {
              // Only an explicitly chosen, locally available fallback. No
              // account change or retries after a provider or quota failure.
              checkSettings(options, { [key]: instance.fallbackModelId });
              model = instance.fallbackModelId;
            }
          }
          await client.setModel(model);
        }
        return id;
      },
      async resume(id, mode) {
        if (instance.custom) throw new AgentError("unsupported");
        return wrap(await client.resume(scope().unwrap(id, approved), mode));
      },
      async fork(id, cursor, mode) {
        if (instance.custom) throw new AgentError("unsupported");
        return wrap(await client.fork(scope().unwrap(id, approved), cursor, mode));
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
      detachCommands: () => !instance.custom && !!client.detachCommands?.(),
      async stopCommand(toolCallId, id) {
        return !instance.custom && ((await client.stopCommand?.(toolCallId, id)) ?? false);
      },
      async refreshOutput(toolCallId) {
        if (!instance.custom) await client.refreshOutput?.(toolCallId);
      },
      async steer(text, attachments) {
        if (instance.custom) throw new AgentError("unsupported");
        await client.steer(text, attachments);
      },
      review: (approval) => client.review(approval),
      approve: (request, option) => client.approve(request, option),
      cancelPermission: (id) => client.cancelPermission(id),
      answer: (id, answer, attachments) => client.answer(id, answer, attachments),
      quota: async () => redact(await client.quota(), instance.secrets),
      conceal(value) {
        // A key file is often echoed line by line.
        for (const part of [value, value.trim(), ...value.split(/\r?\n/)])
          if (part.length >= 6 && !instance.secrets.includes(part)) instance.secrets.push(part);
      },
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
    grantIdentity:
      instance.revision && identity
        ? sessionScope(launch.id, instance.revision).wrap(identity)
        : identity,
    textOnly: textOnly
      ? (cwd: string, emit: AgentSink) => create(cwd, emit, undefined, textOnly)
      : undefined,
  });
}
