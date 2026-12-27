import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  ClientApp,
  type ClientConnection,
  type CreateElicitationResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  ndJsonStream,
  type PromptRequest,
  type PromptResponse,
  RequestError,
  type RequestPermissionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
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
import { blocks, mergeTool } from "./details.ts";
import {
  type Agent,
  AgentError,
  type AgentEvent,
  type AgentFactory,
  checkSettings,
  initialStatus,
} from "./port.ts";
import { endTree, startChild } from "./process.ts";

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
function requireFeature(value: unknown): asserts value {
  if (!value) throw new AgentError("unsupported");
}
type Pending = { cancel: () => void } & (
  | { kind: "approval"; select: (id: string) => void }
  | { kind: "question"; answer: (answer: Answer | null) => void }
);

export function acpFactory(config: Launch): AgentFactory {
  return (cwd, emit) => new AcpAgent(config, cwd, emit);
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
  private readonly pending = new Map<string, Pending>();
  private initialized?: Promise<void>;
  private closing?: Promise<void>;
  private sessionId?: string;
  private earlyCommands?: { sessionId: string; update: SessionUpdate };
  private running?: Promise<string>;
  private stopping = false;
  private load = false;
  private modelKey?: string;
  private preflight = false;
  private readonly nonEditTools = new Set<string>();
  private tools = new Map<string, ReturnType<typeof mergeTool>>();
  private cursors = new Map<string, Cursor>();

  constructor(config: Launch, cwd: string, emit: (event: AgentEvent) => void) {
    this.config = config;
    this.cwd = cwd;
    this.info = initialStatus(config.id);
    this.emit = (event) => {
      if (event.type === "end" || (!this.stopping && !this.closing)) emit(event);
    };
    this.child = startChild(config, cwd);
    this.child.on("error", (err) => this.connection.close(err));
    // ndJsonStream replies to unparseable lines with an id:null protocol
    // error and otherwise waits indefinitely. End this connection on corrupt
    // framing so an outstanding session/prompt also settles.
    const writer = (Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>).getWriter();
    const output = new WritableStream<Uint8Array>({
      write: async (frame) => {
        const message = JSON.parse(new TextDecoder().decode(frame));
        await writer.write(frame);
        if (
          message.id === null &&
          (message.error?.code === -32700 || message.error?.code === -32600)
        )
          this.connection.close(new AgentError("agent_failed"));
      },
      abort: (reason) => writer.abort(reason),
      close: () => writer.close(),
    });
    const stream = ndJsonStream(
      output,
      Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>,
    );
    const app = new ClientApp({ name: "OliverCode" })
      .onNotification("session/update", ({ params }) => {
        if (!this.sessionId && params.update.sessionUpdate === "available_commands_update")
          this.earlyCommands = params;
        if (
          params.sessionId === this.sessionId &&
          (this.running || params.update.sessionUpdate === "available_commands_update") &&
          !this.stopping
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
    this.connection = app.connect(stream);
  }
  private accepts(sessionId: unknown) {
    return this.running && !this.stopping && sessionId === this.sessionId;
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
    // A later edit patch must not erase the fact that the same tool also
    // requested execution. Keep the original operation subject to review.
    if (tool.command !== undefined || (tool.toolKind && tool.toolKind !== "edit"))
      this.nonEditTools.add(id);
    if (tool.toolKind === "edit" && this.nonEditTools.has(id)) tool.detailsMissing = true;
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
  private async call<T>(promise: Promise<T>, timeout = this.config.requestMs ?? 15000): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await (timeout === 0
        ? promise
        : Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new AgentError("timeout")), timeout);
            }),
          ]));
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if (error instanceof RequestError) {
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
    this.info.configOptions = ConfigOption.array().parse(options);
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
    const result = await this.call(
      this.rpc.request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "OliverCode", version: "0.1.0" },
        clientCapabilities: {
          session: { cursors: {}, configOptions: { boolean: {} }, tokenUsage: {} },
          plan: {},
          elicitation: { form: {} },
        },
      }),
    );
    if (result.protocolVersion !== 1) throw new AgentError("version_mismatch");
    const caps = result.agentCapabilities ?? {};
    const session = caps.sessionCapabilities;
    this.info.installed = true;
    this.info.version = result.agentInfo?.version;
    if (this.config.adapterVersion && this.info.version !== this.config.adapterVersion)
      throw new AgentError("version_mismatch");
    this.load = caps.loadSession === true;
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
      .map(({ id, name }) => ({ id, name }));
    if (this.info.capabilities.authStatus) await this.readAuth();
    if (supported(session?.options)) {
      const options = await this.call(this.rpc.request("session/options", { cwd: this.cwd })).catch(
        () => undefined,
      );
      this.preflight = !!options?.configOptions?.length;
      this.models(options?.configOptions);
    }
  }
  private async readAuth() {
    const state = await this.call(this.rpc.request("auth/status", {})).catch(() => undefined);
    this.loginState(state?.state);
  }
  async status() {
    this.initialized ??= this.initialize();
    await this.initialized;
    return AgentStatus.parse(this.info);
  }
  async login(methodId: string) {
    requireFeature(this.info.loginMethods.some((m) => m.id === methodId));
    await this.call(this.rpc.request("authenticate", { methodId }), 120000);
    if (this.info.capabilities.authStatus) await this.readAuth();
    else this.loginState("unknown");
  }
  async logout() {
    requireFeature(this.info.capabilities.logout);
    await this.call(this.rpc.request("logout", {}));
    this.loginState("unauthenticated");
  }
  async quota() {
    if (!this.info.capabilities.quota) return unknown;
    return this.call(this.rpc.request("quota/status", {})).then(quotaOf, () => unknown);
  }
  private attach(sessionId: string, options?: SessionConfigOption[] | null) {
    this.sessionId = z.string().min(1).parse(sessionId);
    this.cursors.clear();
    if (this.earlyCommands?.sessionId === this.sessionId) this.update(this.earlyCommands.update);
    this.earlyCommands = undefined;
    this.models(options);
    return this.sessionId;
  }
  async newSession(settings: Settings = {}) {
    // Only supply options on session/new if session/options advertised them.
    // Some agents report their choices for the first time in the new session.
    const initial = this.preflight && Object.keys(settings).length > 0;
    if (initial) checkSettings(this.info.configOptions, settings);
    const configOptions = initial
      ? Object.entries(settings).map(([configId, value]) =>
          typeof value === "boolean"
            ? { configId, type: "boolean" as const, value }
            : { configId, value },
        )
      : undefined;
    const result = await this.call(
      this.rpc.request<NewSessionResponse, NewSessionRequest>("session/new", {
        cwd: this.cwd,
        mcpServers: [],
        configOptions,
      }),
    );
    return this.attach(result.sessionId, result.configOptions);
  }
  async resume(sessionId: string) {
    requireFeature(this.info.capabilities.resume);
    const params = { sessionId, cwd: this.cwd, mcpServers: [] };
    const result = this.load
      ? await this.call(
          this.rpc.request<LoadSessionResponse, LoadSessionRequest>("session/load", params),
        )
      : await this.call(
          this.rpc.request<ResumeSessionResponse, ResumeSessionRequest>("session/resume", params),
        );
    return this.attach(sessionId, result.configOptions);
  }
  async fork(sessionId: string, cursor: Cursor) {
    requireFeature(this.info.capabilities.fork && cursor.canFork && cursor.anchor);
    const result = await this.call(
      this.rpc.request("session/fork", {
        sessionId,
        cursorId: cursor.cursorId,
        cwd: this.cwd,
        mcpServers: [],
      }),
    );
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
      const result = await this.call(
        this.rpc.request("session/set_config_option", {
          sessionId: this.sessionId,
          configId,
          ...(typeof value === "boolean" ? { type: "boolean" as const, value } : { value }),
        }),
      );
      this.models(result.configOptions);
      if (!this.info.configOptions.some((o) => o.id === configId && o.currentValue === value))
        throw new AgentError("unsupported_config");
    }
  }
  async review(approval: Approval) {
    requireFeature(
      this.info.capabilities.autoReview && this.running && !this.stopping && approval.toolCallId,
    );
    const result = await this.call(
      this.rpc.request("_olivercode/review_permission", {
        sessionId: this.sessionId,
        toolCallId: approval.toolCallId,
        options: approval.options,
      }),
    );
    return z.object({ optionId: z.string().optional() }).parse(result).optionId;
  }
  async steer(text: string, attachments?: Attachment[]) {
    requireFeature(this.info.capabilities.steer && this.running && !this.stopping);
    const result = await this.call(
      this.rpc.request("_session/steering", {
        sessionId: this.sessionId,
        prompt: blocks(text, attachments, this.cwd, this.info.capabilities),
        _meta: { steering: { idleBehavior: "promptRequired" } },
      }),
    );
    requireFeature(z.object({ outcome: z.literal("injected") }).safeParse(result).success);
  }
  async prompt(text: string, attachments?: Attachment[]) {
    if (!this.sessionId || this.running || this.stopping) throw new Error("not_ready");
    this.tools.clear();
    this.nonEditTools.clear();
    const run = this.call(
      this.rpc.request<PromptResponse, PromptRequest>("session/prompt", {
        sessionId: this.sessionId,
        prompt: blocks(text, attachments, this.cwd, this.info.capabilities),
      }),
      0,
    ).then((r) =>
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
    this.cancelAll();
    // Resolve handlers before cancelling so the peer receives cancelled even
    // when it abandons its outstanding requests on session/cancel.
    await nextTick();
    if (this.sessionId && run) {
      const cancelled = this.rpc.notify("session/cancel", { sessionId: this.sessionId });
      await this.call(Promise.allSettled([cancelled, run]), this.config.stopMs ?? 1500).catch(
        () => {},
      );
    }
    await this.close();
  }
  close() {
    this.closing ??= this.dispose();
    return this.closing;
  }
  private async dispose() {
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
