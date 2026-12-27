import { randomUUID } from "node:crypto";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  type AgentRequestMethod,
  type AgentRequestParamsByMethod,
  type AgentRequestResponsesByMethod,
  ClientApp,
  type ClientConnection,
  type CreateElicitationResponse,
  RequestError,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCallUpdate,
} from "@agentclientprotocol/sdk/unstable";
import {
  AgentStatus,
  type Answer,
  Approval,
  type Attachment,
  ConfigOption,
  Cursor,
  LoginState,
  Question,
  Quota,
  type Settings,
  Usage,
} from "@olivercode/contracts";
import { z } from "zod";
import type { Launch } from "./config.ts";
import { asksForSecret, blocks, mergeTool, requiresReview } from "./details.ts";
import {
  type Agent,
  AgentError,
  type AgentEvent,
  type AgentFactory,
  type AgentSink,
  checkSettings,
  initialStatus,
} from "./port.ts";
import { endTree, startChild } from "./process.ts";
import { transport } from "./transport.ts";

const startupMethods = new Set<string>([
  "initialize",
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
]);
const unknown: Quota = { kind: "unknown" };
function quotaOf(data: unknown): Quota {
  const parsed = Quota.safeParse({
    kind: "known",
    pools: z.object({ pools: z.array(z.unknown()) }).safeParse(data).data?.pools,
  });
  return parsed.success ? parsed.data : unknown;
}
function supported(value: unknown) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function failureReason(mapping: Launch["failures"], data: unknown) {
  if (!mapping || !data || typeof data !== "object") return;
  const raw: unknown = Reflect.get(data, mapping.field);
  const tags =
    typeof raw === "string" ? [raw] : raw && typeof raw === "object" ? Object.keys(raw) : [];
  const tag = tags.length === 1 && tags[0];
  if (tag && Object.hasOwn(mapping.reasons, tag)) return mapping.reasons[tag];
}
function requireFeature(value: unknown): asserts value {
  if (!value) throw new AgentError("unsupported");
}
type Pending = { cancel: () => void } & (
  | { kind: "approval"; select: (id: string) => void }
  | { kind: "question"; answer: (answer: Answer | null) => void }
);

export function acpFactory(config: Launch): AgentFactory {
  return Object.assign((cwd: string, emit: AgentSink) => new AcpAgent(config, cwd, emit), {
    label: config.name,
  });
}

// One connection per active task. A fresh connection resumes from the stored
// session id. No session replay is forwarded as new assistant output.
class AcpAgent implements Agent {
  private readonly child;
  private readonly connection: ClientConnection;
  private readonly config: Launch;
  private readonly cwd: string;
  private readonly emit: (event: AgentEvent) => void;
  private readonly info: AgentStatus;
  private readonly shutdown = new AbortController();
  private readonly pending = new Map<string, Pending>();
  private initialized?: Promise<void>;
  private closing?: Promise<void>;
  private sessionId?: string;
  private earlyCommands?: { sessionId: string; update: SessionUpdate };
  private running?: Promise<string>;
  private stopping = false;
  private draining = false;
  private readonly stream;
  private load = false;
  private setupOptions = false;
  private modeVerified = false;
  private modelKey?: string;
  private preflight = false;
  private readonly manualReviewTools = new Set<string>();
  private tools = new Map<string, ReturnType<typeof mergeTool>>();
  private cursors = new Map<string, Cursor>();

  constructor(config: Launch, cwd: string, emit: AgentSink) {
    this.config = config;
    this.cwd = cwd;
    this.info = initialStatus(config.id, config.name);
    this.emit = (event) => {
      if (event.type === "end" || ((!this.stopping || this.draining) && !this.closing))
        emit(event, this.draining);
    };
    this.child = startChild(config, cwd);
    let deadline: NodeJS.Timeout | undefined;
    // A descendant can keep stdout open after the peer exits.
    this.stream = transport(this.child, () => {
      if (this.closing) return;
      deadline ??= setTimeout(
        () => this.connection.close(new AgentError("agent_failed")),
        this.stopMs,
      );
      deadline.unref();
    });
    const app = new ClientApp({ name: "OliverCode" })
      .onNotification("session/update", ({ params }) => {
        if (!this.sessionId && params.update.sessionUpdate === "available_commands_update")
          this.earlyCommands = params;
        if (
          params.sessionId === this.sessionId &&
          (this.running ||
            params.update.sessionUpdate === "available_commands_update" ||
            params.update.sessionUpdate === "current_mode_update" ||
            params.update.sessionUpdate === "config_option_update") &&
          (!this.stopping || this.draining)
        )
          this.update(params.update);
      })
      .onNotification("quota/status_update", ({ params }) => {
        if (this.info.capabilities.quota) this.emit({ type: "quota", quota: quotaOf(params) });
      })
      .onNotification("auth/status_update", ({ params }) => {
        if (this.info.capabilities.authStatus) this.loginState(params.state);
      })
      .onRequest("session/request_permission", ({ params, signal }) => {
        if (!this.accepts(params.sessionId)) return { outcome: { outcome: "cancelled" as const } };
        const requestId = randomUUID();
        const tool = this.observeTool(params.toolCall);
        const approval = Approval.parse({
          ...tool,
          requestId,
          status: "pending",
          toolCallId: params.toolCall.toolCallId,
          title: tool.title ?? "",
          options: params.options,
        });
        return new Promise<RequestPermissionResponse>((resolve) => {
          this.track(requestId, signal, {
            kind: "approval",
            cancel: () => resolve({ outcome: { outcome: "cancelled" } }),
            select: (optionId) => {
              if (!approval.options.some((o) => o.optionId === optionId))
                throw new Error("unknown_option");
              resolve({ outcome: { outcome: "selected", optionId } });
            },
          });
          this.emit({ type: "approval", approval });
        });
      })
      .onRequest("elicitation/create", ({ params, signal }) => {
        if (params.mode !== "form" || !("sessionId" in params) || !this.accepts(params.sessionId))
          return { action: "cancel" };
        if (asksForSecret(params.requestedSchema)) return { action: "decline" };
        const requestId = randomUUID();
        const question = Question.parse({
          requestId,
          status: "pending",
          toolCallId: params.toolCallId ?? undefined,
          message: params.message,
          schema: params.requestedSchema,
        });
        return new Promise<CreateElicitationResponse>((resolve) => {
          this.track(requestId, signal, {
            kind: "question",
            cancel: () => resolve({ action: "cancel" }),
            answer: (content) =>
              resolve(content === null ? { action: "decline" } : { action: "accept", content }),
          });
          this.emit({ type: "question", question });
        });
      });
    this.connection = app.connect(this.stream);
    void this.connection.closed.then(() => clearTimeout(deadline));
  }
  private get stopMs() {
    return Math.max(1, this.config.stopMs ?? 1500);
  }
  private accepts(sessionId: unknown) {
    return this.running && (!this.stopping || this.draining) && sessionId === this.sessionId;
  }
  private track(id: string, signal: AbortSignal, pending: Pending) {
    this.pending.set(id, pending);
    signal.addEventListener(
      "abort",
      () => {
        if (this.pending.delete(id)) {
          pending.cancel();
          this.emit({ type: "cancel_request", requestId: id });
        }
      },
      { once: true },
    );
  }
  private cancelAll() {
    for (const p of this.pending.values()) p.cancel();
    this.pending.clear();
  }
  approve(requestId: string, optionId: string) {
    const p = this.pending.get(requestId);
    if (p?.kind !== "approval") throw new Error("stale_request");
    p.select(optionId);
    this.pending.delete(requestId);
  }
  answer(requestId: string, answer: Answer | null) {
    const p = this.pending.get(requestId);
    if (p?.kind !== "question") throw new Error("stale_request");
    p.answer(answer);
    this.pending.delete(requestId);
  }
  private observeTool(update: ToolCallUpdate) {
    const id = update.toolCallId;
    const tool = mergeTool(update, this.tools.get(id));
    // A partial patch must not clear a previous command or destructive edit.
    if (requiresReview(update, tool)) this.manualReviewTools.add(id);
    if (tool.toolKind === "edit" && this.manualReviewTools.has(id)) tool.detailsMissing = true;
    this.tools.set(id, tool);
    this.emit(tool);
    return tool;
  }
  private update(u: SessionUpdate) {
    switch (u.sessionUpdate) {
      case "available_commands_update":
        this.info.capabilities.compact = u.availableCommands.some((c) => c.name === "compact");
        this.emit({
          type: "commands",
          commands: u.availableCommands
            .filter((c) => c.name.trim())
            .map(({ name, description }) => ({ name, description })),
        });
        break;
      case "agent_message_chunk":
      case "agent_thought_chunk":
        if (u.content.type === "text")
          this.emit({
            type: "message",
            role: u.sessionUpdate === "agent_thought_chunk" ? "thought" : "assistant",
            text: u.content.text,
            messageId: u.messageId ?? undefined,
          });
        break;
      case "tool_call":
      case "tool_call_update": {
        this.observeTool(u);
        for (const content of u.content ?? [])
          if (content.type === "diff") this.emit({ type: "file", path: content.path });
        break;
      }
      case "plan":
        this.emit({ type: "plan", steps: u.entries });
        break;
      case "plan_update":
        this.emit({
          type: "plan",
          planId: u.plan.planId,
          steps: u.plan.type === "items" ? u.plan.entries : [],
          markdown: u.plan.type === "markdown" ? u.plan.content : undefined,
        });
        break;
      case "plan_removed":
        this.emit({ type: "plan", planId: u.planId, steps: [], removed: true });
        break;
      case "usage_update":
        this.emit({ type: "usage", usage: Usage.parse(u) });
        break;
      case "cursor_update": {
        const previous = this.cursors.get(u.cursorId);
        const cursor = Cursor.parse({
          cursorId: u.cursorId,
          anchor: u.anchor ?? previous?.anchor,
          canFork:
            this.info.capabilities.fork &&
            (u.capabilities ? supported(u.capabilities.fork) : previous?.canFork === true),
        });
        if (!cursor.anchor) return;
        this.cursors.set(cursor.cursorId, cursor);
        this.emit({ type: "cursor", cursor });
        break;
      }
      case "current_mode_update":
        this.modeVerified = u.currentModeId === this.config.permissionMode;
        break;
      case "config_option_update":
        this.models(u.configOptions);
        break;
    }
  }
  private get rpc() {
    return this.connection.agent;
  }
  private loginState(value: unknown) {
    this.info.login = LoginState.safeParse(value).data ?? "unknown";
    this.emit({ type: "login", login: this.info.login });
  }
  private call<M extends AgentRequestMethod>(
    method: M,
    params: AgentRequestParamsByMethod[M],
  ): Promise<AgentRequestResponsesByMethod[M]>;
  private call(
    method: "_session/steering" | "_olivercode/review_permission",
    params: unknown,
  ): Promise<unknown>;
  private async call(method: string, params: unknown) {
    const opening = startupMethods.has(method);
    const ms =
      this.config.requestMs ?? (opening ? 90_000 : method === "authenticate" ? 600_000 : 15_000);
    const deadline = new AbortController();
    const signal = AbortSignal.any([this.shutdown.signal, deadline.signal]);
    let timer: NodeJS.Timeout | undefined;
    try {
      signal.throwIfAborted();
      // Prompts have their own session/cancel handshake and no deadline.
      if (method === "session/prompt") return await this.rpc.request(method, params);
      if (ms > 0)
        timer = setTimeout(
          () => deadline.abort(new AgentError(opening ? "startup_timeout" : "timeout")),
          ms,
        );
      return await this.rpc.request(method, params, {
        cancellationSignal: signal,
        stopWaitingOnCancel: true,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof AgentError) throw error;
      if (error instanceof RequestError) {
        if (error.code === -32603) {
          const reason = failureReason(this.config.failures, error.data);
          if (reason) throw new AgentError(reason);
        }
        if (error.code === -32800) throw new AgentError("cancelled");
        if (error.code === -32000) {
          this.loginState("unauthenticated");
          throw new AgentError("login_required");
        }
        if (error.code === -32003 && this.info.capabilities.quota) {
          const resetsAt = z
            .object({ resetsAt: z.iso.datetime({ offset: true }) })
            .safeParse(error.data).data?.resetsAt;
          throw new AgentError("quota_exhausted", resetsAt);
        }
      }
      if (!this.child.pid) throw new AgentError("not_installed");
      throw new AgentError("agent_failed");
    } finally {
      clearTimeout(timer);
    }
  }
  private models(options?: SessionConfigOption[] | null) {
    if (!options) return;
    // Never expose a second switch that could bypass task permission checks.
    const mode = this.config.permissionMode;
    const modes = options.filter((o) => o.id === "mode");
    this.modeVerified = modes.length === 1 && modes[0]?.currentValue === mode;
    this.info.configOptions = ConfigOption.array().parse(
      mode ? options.filter((o) => o.id !== "mode") : options,
    );
    this.info.models = [];
    this.modelKey = undefined;
    this.emit({ type: "config", configOptions: this.info.configOptions });
    const option = options.find((o) => o.category === "model");
    if (option?.type !== "select") return;
    this.modelKey = option.id;
    this.info.models = option.options
      .flatMap((o) => ("options" in o ? o.options : [o]))
      .map((o) => ({ id: o.value, name: o.name }));
  }
  private async initialize() {
    const result = await this.call("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "OliverCode", version: "0.1.0" },
      clientCapabilities: {
        session: { cursors: {}, configOptions: { boolean: {} }, tokenUsage: {} },
        plan: {},
        elicitation: { form: {} },
      },
    });
    if (result.protocolVersion !== 1) throw new AgentError("version_mismatch");
    const caps = result.agentCapabilities ?? {};
    const session = caps.sessionCapabilities;
    this.info.installed = true;
    this.info.version = result.agentInfo?.version;
    if (this.config.adapterVersion && this.info.version !== this.config.adapterVersion)
      throw new AgentError("version_mismatch");
    // We already have the transcript. Prefer restoring without replay.
    this.load = caps.loadSession === true && !supported(session?.resume);
    this.setupOptions = supported(session?.options);
    const extensions = z
      .object({ autoReview: z.boolean().optional() })
      .safeParse(result._meta?.olivercode).data;
    this.info.capabilities = {
      image: caps.promptCapabilities?.image === true,
      // ACP v1 requires resource links even without embedded context.
      file: true,
      embeddedContext: caps.promptCapabilities?.embeddedContext === true,
      resume: this.load || supported(session?.resume),
      fork: supported(session?.fork),
      steer: z.object({ supported: z.literal(true) }).safeParse(result._meta?.steering).success,
      quota: supported(caps.quota),
      logout: supported(caps.auth?.logout),
      authStatus: supported(caps.auth?.status),
      autoReview: extensions?.autoReview === true,
      compact: false,
    };
    this.info.loginMethods = (result.authMethods ?? [])
      .filter((m) => !("type" in m && m.type === "terminal"))
      .filter((m) => !this.config.loginMethods || this.config.loginMethods.includes(m.id))
      .map(({ id, name }) => ({ id, name }));
    if (this.info.capabilities.authStatus) await this.readAuth();
    if (this.setupOptions) {
      const options = await this.call("session/options", { cwd: this.cwd }).catch(() => undefined);
      this.preflight = !!options?.configOptions?.length;
      this.models(options?.configOptions);
    }
  }
  private async readAuth() {
    const state = await this.call("auth/status", {}).catch(() => undefined);
    this.loginState(state?.state);
  }
  async status() {
    this.initialized ??= this.initialize();
    await this.initialized;
    return AgentStatus.parse(this.info);
  }
  async login(methodId: string) {
    requireFeature(this.info.loginMethods.some((m) => m.id === methodId));
    await this.call("authenticate", { methodId });
    if (this.info.capabilities.authStatus) await this.readAuth();
    else this.loginState("unknown");
  }
  async logout() {
    requireFeature(this.info.capabilities.logout);
    await this.call("logout", {});
    // Another configured provider may still be active after CLI sign-out.
    if (this.info.capabilities.authStatus) await this.readAuth();
    else this.loginState("unauthenticated");
  }
  async quota() {
    if (!this.info.capabilities.quota) return unknown;
    return this.call("quota/status", {}).then(quotaOf, () => unknown);
  }
  private setup(settings: Settings = {}) {
    const mode = this.config.permissionMode;
    if (mode && (!this.setupOptions || Object.hasOwn(settings, "mode")))
      throw new AgentError("unsupported_config");
    // User choices need preflight validation. Some peers only report them on
    // setup, in which case the scheduler applies them before the first prompt.
    const initial = this.preflight ? settings : {};
    checkSettings(this.info.configOptions, initial);
    const configOptions = [
      ...(mode ? [{ configId: "mode", value: mode }] : []),
      ...Object.entries(initial).map(([configId, value]) =>
        typeof value === "boolean"
          ? { configId, type: "boolean" as const, value }
          : { configId, value },
      ),
    ];
    return {
      cwd: this.cwd,
      mcpServers: [],
      configOptions: configOptions.length ? configOptions : undefined,
    };
  }
  private assertMode() {
    if (this.config.permissionMode && !this.modeVerified)
      throw new AgentError("unsupported_config");
  }
  private attach(sessionId: string, options?: SessionConfigOption[] | null) {
    // Both pinned peers may silently skip unsupported initial values.
    this.modeVerified = false;
    this.models(options);
    this.assertMode();
    this.sessionId = z.string().min(1).parse(sessionId);
    this.cursors.clear();
    if (this.earlyCommands?.sessionId === this.sessionId) this.update(this.earlyCommands.update);
    this.earlyCommands = undefined;
    return this.sessionId;
  }
  async newSession(settings: Settings = {}) {
    const result = await this.call("session/new", this.setup(settings));
    return this.attach(result.sessionId, result.configOptions);
  }
  async resume(sessionId: string) {
    requireFeature(this.info.capabilities.resume);
    const params = { sessionId, ...this.setup() };
    const result = this.load
      ? await this.call("session/load", params)
      : await this.call("session/resume", params);
    return this.attach(sessionId, result.configOptions);
  }
  async fork(sessionId: string, cursor: Cursor) {
    requireFeature(this.info.capabilities.fork && cursor.canFork && cursor.anchor);
    const result = await this.call("session/fork", {
      ...this.setup(),
      sessionId,
      cursorId: cursor.cursorId,
    });
    return this.attach(result.sessionId, result.configOptions);
  }
  async setModel(modelId: string) {
    requireFeature(
      this.sessionId && this.modelKey && this.info.models.some((m) => m.id === modelId),
    );
    await this.setConfig({ [this.modelKey]: modelId });
  }
  async setConfig(settings: Settings) {
    requireFeature(this.sessionId);
    checkSettings(this.info.configOptions, settings);
    for (const [configId, value] of Object.entries(settings)) {
      // Each change may alter the remaining options.
      checkSettings(this.info.configOptions, { [configId]: value });
      if (this.info.configOptions.find((o) => o.id === configId)?.currentValue === value) continue;
      const result = await this.call("session/set_config_option", {
        sessionId: this.sessionId,
        configId,
        ...(typeof value === "boolean" ? { type: "boolean" as const, value } : { value }),
      });
      this.models(result.configOptions);
      if (!this.info.configOptions.some((o) => o.id === configId && o.currentValue === value))
        throw new AgentError("unsupported_config");
    }
  }
  async review(approval: Approval) {
    requireFeature(
      this.info.capabilities.autoReview && this.running && !this.stopping && approval.toolCallId,
    );
    const result = await this.call("_olivercode/review_permission", {
      sessionId: this.sessionId,
      toolCallId: approval.toolCallId,
      options: approval.options,
    });
    return z.object({ optionId: z.string().optional() }).parse(result).optionId;
  }
  async steer(text: string, attachments?: Attachment[]) {
    requireFeature(this.info.capabilities.steer && this.running && !this.stopping);
    this.assertMode();
    const result = await this.call("_session/steering", {
      sessionId: this.sessionId,
      prompt: blocks(text, attachments, this.cwd, this.info.capabilities),
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    requireFeature(z.object({ outcome: z.literal("injected") }).safeParse(result).success);
  }
  async prompt(text: string, attachments?: Attachment[]) {
    if (!this.sessionId || this.running || this.stopping) throw new Error("not_ready");
    this.assertMode();
    this.tools.clear();
    this.manualReviewTools.clear();
    const run = this.call("session/prompt", {
      sessionId: this.sessionId,
      prompt: blocks(text, attachments, this.cwd, this.info.capabilities),
    }).then((r) =>
      z
        .enum(["end_turn", "cancelled", "refusal", "max_tokens", "max_turn_requests"])
        .parse(r.stopReason),
    );
    this.running = run;
    let reason = "agent_failed";
    try {
      reason = await run;
      return reason;
    } catch (e) {
      if (e instanceof AgentError) reason = e.message;
      throw e;
    } finally {
      this.running = undefined;
      this.cancelAll();
      this.emit({ type: "end", reason: this.stopping ? "cancelled" : reason });
    }
  }
  async stop() {
    this.stopping = true;
    const run = this.running;
    const sessionId = this.sessionId;
    if (sessionId && run) {
      this.draining = true;
      const cancel = async () => {
        await Promise.race([this.stream.drain(), this.connection.closed]);
        this.draining = false;
        this.cancelAll();
        // Send cancelled replies before the peer abandons its requests.
        await nextTick();
        if (!this.closing) await this.rpc.notify("session/cancel", { sessionId });
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.allSettled([cancel(), run]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, this.stopMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        this.draining = false;
      }
    }
    await this.close();
  }
  close() {
    this.closing ??= this.dispose();
    return this.closing;
  }
  private async dispose() {
    this.shutdown.abort(new AgentError("cancelled"));
    this.cancelAll();
    await nextTick();
    try {
      await endTree(this.child);
    } finally {
      this.connection.close();
      this.child.stdin.destroy();
      this.child.stdout.destroy();
      this.child.stderr.destroy();
    }
  }
}
