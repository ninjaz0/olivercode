import { createHash, randomUUID } from "node:crypto";
import { setImmediate as nextTick } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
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
  NativeHelper,
  Question,
  Quota,
  type Settings,
  Usage,
} from "@olivercode/contracts";
import { z } from "zod";
import { guardCommands } from "../../launcher/command-owner.ts";
import { endTree as endDescendants } from "../../terminal/src/tree.ts";
import type { AgentMode, Launch } from "./config.ts";
import { asksForSecret, blocks, mergeTool, requiresReview } from "./details.ts";
import {
  type Agent,
  AgentError,
  type AgentEvent,
  type AgentFactory,
  type AgentSink,
  availableCommand,
  checkSettings,
  initialStatus,
  reservedCommand,
  type ToolBinding,
} from "./port.ts";
import { endTree, startChild } from "./process.ts";
import { transport } from "./transport.ts";
import {
  asyncMeta,
  BackgroundCommands,
  supportsAsync,
  terminalOutput,
} from "./vendors/background.ts";
import { claudeSession } from "./vendors/claude.ts";
import { vendorCommands } from "./vendors/options.ts";
import { accountDigest } from "./vendors/session.ts";

const nativeUpdate = z.object({
  olivercode: z.object({ child: NativeHelper.omit({ sessionId: true }) }),
});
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
    plan: z.object({ plan: z.string().trim().min(1).max(100) }).safeParse(data).data?.plan,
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
  | { kind: "question"; answer: (answer: Answer | null, attachments?: Attachment[]) => void }
);

function modeKeys({ modes }: Launch) {
  return new Set([modes?.do, modes?.plan, modes?.readOnly].flatMap((m) => Object.keys(m ?? {})));
}

export function acpFactory(config: Launch): AgentFactory {
  return Object.assign(
    (cwd: string, emit: AgentSink, options?: { suggestions?: boolean }) =>
      new AcpAgent(config, cwd, emit, !!(config.nativeSuggestions && options?.suggestions)),
    {
      nativeSuggestions: config.nativeSuggestions,
      label: config.name,
      textOnly:
        config.modes?.readOnly && config.modes.textOnlyMeta
          ? (cwd: string, emit: AgentSink) =>
              new AcpAgent(
                {
                  ...config,
                  mcp: false,
                  modes: config.modes && {
                    ...config.modes,
                    readOnlyMeta: config.modes.textOnlyMeta,
                  },
                },
                cwd,
                emit,
              )
          : undefined,
      // Persist a configuration fingerprint, never the launch arguments or environment.
      grantIdentity: createHash("sha256")
        .update(
          JSON.stringify([
            config.id,
            config.adapterVersion,
            config.command,
            config.args,
            config.modes,
            config.env?.CODEX_PATH,
            config.env?.CLAUDE_CODE_EXECUTABLE,
            config.mcp,
            ...(config.vendor ? [config.vendor] : []),
          ]),
        )
        .digest("hex"),
      modes: {
        plan: !!config.modes?.plan,
        readOnly: !!config.modes?.readOnly,
        keys: modeKeys(config),
      },
    },
  );
}

// One connection per active task. A fresh connection resumes from the stored
// session id. No session replay is forwarded as new assistant output.
class AcpAgent implements Agent {
  private readonly child;
  get processId() {
    return this.child.exitCode === null && this.child.signalCode === null
      ? this.child.pid
      : undefined;
  }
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
  private commands: BackgroundCommands;
  private releaseOwner?: () => Promise<void>;
  private negotiated = false;
  private readonly background = new Set<string>();
  private finishedChildren?: () => void;
  private stopping = false;
  private draining = false;
  private readonly stream;
  private load = false;
  private setupOptions = false;
  private mode: AgentMode = "do";
  private modeVerified = false;
  private exitInterrupted = false;
  private readonly protectedOptions: Set<string>;
  private modelKey?: string;
  private preflight = false;
  private readonly manualReviewTools = new Set<string>();
  private tools = new Map<string, ReturnType<typeof mergeTool>>();
  private cursors = new Map<string, Cursor>();

  private readonly suggest: boolean;
  constructor(config: Launch, cwd: string, emit: AgentSink, suggest = false) {
    this.suggest = suggest;
    this.config = config;
    this.protectedOptions = modeKeys(config);
    this.cwd = cwd;
    this.info = initialStatus(config.id, config.name);
    this.emit = (event) => {
      if (event.type === "background_resume" && !this.closing) {
        // A late autonomous turn is already running. ACP has no pre-turn
        // barrier in which to reserve the folder and take a new snapshot.
        if (this.commands.open && !this.running) {
          // The adapter can interrupt an autonomous turn by its own ID,
          // without stopping unrelated servers. No permission is accepted
          // while this connection is parked. A failed interrupt closes it.
          const stop = this.call("_session/async_task/stop", {
            sessionId: this.sessionId,
            asyncTaskId: event.asyncTaskId,
          });
          void stop
            .catch(() => undefined)
            .then((result) => {
              if (
                !z.object({ stopped: z.literal(true) }).safeParse(result).success &&
                !this.closing
              )
                this.emit({ type: "background_closed" });
            });
        } else {
          this.stopping = true;
          void this.close().catch(() => {});
        }
        emit(event);
        return;
      }
      if (
        event.type === "end" ||
        event.type === "tokens" ||
        ((!this.stopping || this.draining) && !this.closing)
      )
        emit(event, this.draining);
    };
    this.commands = new BackgroundCommands(this.emit, (toolCallId, title) => {
      this.observeTool({
        toolCallId,
        kind: "execute",
        title: this.tools.get(toolCallId)?.title ?? title,
      });
    });
    this.child = startChild(config, cwd);
    let deadline: NodeJS.Timeout | undefined;
    // A descendant can keep stdout open after the peer exits.
    this.stream = transport(
      this.child,
      () => {
        if (this.closing) return;
        deadline ??= setTimeout(
          () => this.connection.close(new AgentError("agent_failed")),
          this.stopMs,
        );
        deadline.unref();
      },
      (frame) =>
        !!(
          this.negotiated &&
          !this.stopping &&
          this.sessionId &&
          this.commands.consume(frame, this.sessionId, !!this.running)
        ),
    );
    const app = new ClientApp({ name: "OliverCode" })
      .onNotification("session/update", ({ params }) => {
        if (!this.sessionId && params.update.sessionUpdate === "available_commands_update")
          this.earlyCommands = params;
        if (
          params.sessionId === this.sessionId &&
          (this.running ||
            (params.update.sessionUpdate === "tool_call_update" &&
              this.commands.get(params.update.toolCallId)) ||
            (this.suggest && params.update.sessionUpdate === "prompt_suggestions_update") ||
            params.update.sessionUpdate === "available_commands_update" ||
            params.update.sessionUpdate === "current_mode_update" ||
            params.update.sessionUpdate === "config_option_update") &&
          (!this.stopping ||
            this.draining ||
            params.update.sessionUpdate === "token_usage" ||
            params.update.sessionUpdate === "usage_update")
        )
          this.update(params.update);
      })
      .onNotification("quota/status_update", ({ params }) => {
        if (this.info.capabilities.quota) this.emit({ type: "quota", quota: quotaOf(params) });
      })
      .onNotification("auth/status_update", ({ params }) => {
        if (this.info.capabilities.authStatus) this.loginState(params.state, params._meta);
      })
      .onRequest("session/request_permission", ({ params, signal }) => {
        if (!this.accepts(params.sessionId)) return { outcome: { outcome: "cancelled" as const } };
        const exit = this.config.modes?.exit;
        if (exit && params.options.some((o) => exit.allow.includes(o.optionId))) {
          const refusal = params.options.filter((o) => o.optionId === exit.reject);
          if (refusal.length !== 1 || refusal[0]?.kind !== "reject_once")
            return { outcome: { outcome: "cancelled" as const } };
          if (this.mode !== "do" && this.modeVerified && !this.stopping) {
            // Use the full structured input. Tool previews may be truncated.
            const input = params.toolCall.rawInput;
            const content = z.object({ plan: z.string() }).safeParse(input).data;
            this.emit({ type: "plan_exit", markdown: content?.plan });
            this.exitInterrupted = !!exit.interrupts;
          }
          return { outcome: { outcome: "selected" as const, optionId: exit.reject } };
        }
        const requestId = randomUUID();
        const tool = this.observeTool(params.toolCall);
        const approval = Approval.parse({
          ...tool,
          requestId,
          status: "pending",
          toolCallId: params.toolCall.toolCallId,
          title: tool.title ?? "",
          options:
            this.config.driverId === "opencode"
              ? params.options.map((option) =>
                  option.kind === "allow_always" && option.optionId === "always"
                    ? { ...option, name: "在这个项目里一直允许同类操作" }
                    : option,
                )
              : params.options,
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
        // Standard form replies contain scalar fields only. Never infer file support
        // from ordinary prompt capabilities: require explicit per-request opt-in.
        const extension = z
          .object({ files: z.boolean().optional(), images: z.boolean().optional() })
          .safeParse(params._meta?.["olivercode/attachments"]);
        const files = !!extension.data?.files && this.info.capabilities.file;
        const images = !!extension.data?.images && this.info.capabilities.image;
        const question = Question.parse({
          accepts: files || images ? { files, images } : undefined,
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
            answer: (content, attachments) => {
              if (attachments?.some((a) => (a.type === "file" ? !files : !images)))
                throw new AgentError("unsupported");
              const extra = attachments?.length
                ? {
                    _meta: {
                      "olivercode/attachments": blocks(
                        "",
                        attachments,
                        this.cwd,
                        this.info.capabilities,
                      ).slice(1),
                    },
                  }
                : {};
              resolve(
                content === null ? { action: "decline" } : { action: "accept", content, ...extra },
              );
            },
          });
          this.emit({ type: "question", question });
        });
      });
    this.connection = app.connect(this.stream);
    void this.connection.closed.then(() => {
      clearTimeout(deadline);
      if (!this.closing && this.commands.open && !this.running)
        this.emit({ type: "background_closed" });
    });
  }
  private get stopMs() {
    return Math.max(1, this.config.stopMs ?? 1500);
  }
  private accepts(sessionId: unknown) {
    return (
      this.running &&
      (!this.stopping || this.draining) &&
      !this.closing &&
      (!this.config.modes || this.modeVerified) &&
      sessionId === this.sessionId
    );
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
  cancelPermission(requestId: string) {
    const p = this.pending.get(requestId);
    if (p?.kind !== "approval") throw new Error("stale_request");
    p.cancel();
    this.pending.delete(requestId);
  }
  approve(requestId: string, optionId: string) {
    const p = this.pending.get(requestId);
    if (p?.kind !== "approval") throw new Error("stale_request");
    p.select(optionId);
    this.pending.delete(requestId);
  }
  answer(requestId: string, answer: Answer | null, attachments?: Attachment[]) {
    const p = this.pending.get(requestId);
    if (p?.kind !== "question") throw new Error("stale_request");
    p.answer(answer, attachments);
    this.pending.delete(requestId);
  }
  private observeTool(update: ToolCallUpdate) {
    const id = update.toolCallId;
    const previous = this.tools.get(id);
    const tool = mergeTool(update, previous);
    if (
      this.mode !== "do" &&
      previous &&
      (previous.command ||
        previous.diffs.length ||
        ["edit", "delete", "move", "execute", "switch_mode", "other"].includes(
          previous.toolKind ?? "",
        ))
    )
      tool.toolKind = previous.command || previous.diffs.length ? "other" : previous.toolKind;
    // A partial patch must not clear a previous command or destructive edit.
    if (requiresReview(update, tool)) this.manualReviewTools.add(id);
    if (tool.toolKind === "edit" && this.manualReviewTools.has(id)) tool.detailsMissing = true;
    const shell = this.commands.get(id);
    if (shell) {
      if (!this.releaseOwner && process.platform !== "win32")
        this.releaseOwner = guardCommands(this.child);
      tool.backgroundCommand = shell.status;
      tool.status =
        shell.status.state === "completed"
          ? "completed"
          : shell.status.state === "failed" || shell.status.state === "stopped"
            ? "failed"
            : "in_progress";
    }
    this.tools.set(id, tool);
    if (!isDeepStrictEqual(previous, tool)) this.emit(tool);
    if (tool.command || tool.toolKind === "execute") {
      const data = terminalOutput(update._meta, id);
      if (data) {
        this.commands.output(id, data);
        return tool;
      }
      const blocks = update.content?.flatMap((c) =>
        c.type === "content" && c.content.type === "text" ? [c.content.text] : [],
      );
      const raw = update.rawOutput;
      const text = blocks?.length
        ? blocks.join("\n")
        : typeof raw === "string"
          ? raw
          : raw && typeof raw === "object" && "stdout" in raw && typeof raw.stdout === "string"
            ? raw.stdout
            : undefined;
      if (text !== undefined) this.emit({ type: "output", toolCallId: id, text });
    }
    return tool;
  }
  private update(u: SessionUpdate) {
    const report = u._meta && nativeUpdate.safeParse(u._meta);
    if (this.sessionId && this.running && !this.stopping && report?.success) {
      const { child } = report.data.olivercode;
      if (child.state === "running") this.background.add(child.childId);
      else this.background.delete(child.childId);
      if (!this.background.size) this.finishedChildren?.();
      this.emit({
        type: "child_updated",
        child: { ...report.data.olivercode.child, sessionId: this.sessionId },
      });
    }
    switch (u.sessionUpdate) {
      case "prompt_suggestions_update": {
        if (!this.suggest) break;
        const prompt = u.suggestions[0]?.prompt;
        const block = prompt?.length === 1 ? prompt[0] : undefined;
        this.emit({ type: "suggestion", text: block?.type === "text" ? block.text : undefined });
        break;
      }
      case "available_commands_update":
        this.info.capabilities.compact = u.availableCommands.some((c) => c.name === "compact");
        this.emit({
          type: "commands",
          commands: vendorCommands(
            this.config.driverId ?? this.config.id,
            u.availableCommands
              .filter(availableCommand)
              .map(({ name, description }) => ({ name, description })),
          ),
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
            ...(u._meta?.["olivercode/background"] === true ? { background: true } : {}),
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
      case "token_usage":
        this.emit({ type: "tokens", source: "call", usage: u.usage, model: u.model });
        break;
      case "usage_update": {
        const usage = Usage.parse(u);
        if (this.stopping && !this.draining) {
          // A late running total can still be the baseline for a resume.
          if (usage.cumulativeUsage !== undefined)
            this.emit({ type: "tokens", source: "session", usage });
        } else this.emit({ type: "usage", usage });
        break;
      }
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
        if (this.config.modes && u.currentModeId !== this.config.modes[this.mode]?.mode)
          this.invalidateMode();
        break;
      case "config_option_update":
        this.models(u.configOptions);
        break;
    }
  }
  private get rpc() {
    return this.connection.agent;
  }
  private account?: string;
  accountDigest() {
    return this.account;
  }
  private loginState(value: unknown, meta?: unknown) {
    this.account =
      value === "authenticated"
        ? accountDigest(this.config.driverId ?? this.config.id, meta)
        : undefined;
    this.info.login = LoginState.safeParse(value).data ?? "unknown";
    this.emit({ type: "login", login: this.info.login });
  }
  private call<M extends AgentRequestMethod>(
    method: M,
    params: AgentRequestParamsByMethod[M],
  ): Promise<AgentRequestResponsesByMethod[M]>;
  private call(
    method: "_session/async_task/stop" | "_session/steering" | "_olivercode/review_permission",
    params: unknown,
  ): Promise<unknown>;
  private async call(method: string, params: unknown) {
    const opening = startupMethods.has(method);
    const ms =
      this.config.requestMs ??
      (method === "authenticate"
        ? 600_000
        : (this.config.responseMs ?? (opening ? 90_000 : 15_000)));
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
        if (method === "session/fork" && [-32002, -32601, -32602].includes(error.code))
          throw new AgentError("fork_unavailable");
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
        // The vendor answered and refused this conversation. A crash or a timeout
        // is not a refusal: the same conversation can still be tried again.
        if (method === "session/resume" || method === "session/load")
          throw new AgentError("session_lost");
      }
      if (!this.child.pid) throw new AgentError("not_installed");
      throw new AgentError("agent_failed");
    } finally {
      clearTimeout(timer);
    }
  }
  private invalidateMode() {
    this.modeVerified = false;
    this.cancelAll();
    if (this.running && this.mode !== "do") void this.close().catch(() => {});
  }
  private models(options?: SessionConfigOption[] | null, attach = false) {
    if (!options) return;
    // Never expose a second switch that could bypass task permission checks.
    const modes = this.config.modes;
    if (modes) {
      const matches = (mode: AgentMode, current = false) => {
        const expected = Object.entries(modes[mode] ?? {});
        return (
          this.setupOptions &&
          expected.length > 0 &&
          expected.every(([key, value]) => {
            const found = options.filter((o) => o.id === key);
            const option = found[0];
            return (
              found.length === 1 &&
              option?.type === "select" &&
              (!current || option.currentValue === value) &&
              option.options
                .flatMap((o) => ("options" in o ? o.options : [o]))
                .filter((o) => o.value === value).length === 1
            );
          })
        );
      };
      this.info.capabilities.plan = matches("plan");
      this.info.capabilities.readOnly = matches("readOnly");
      if (modes.textOnlyMeta) this.info.capabilities.textOnly = this.info.capabilities.readOnly;
      // A single mode update can invalidate a multi-option mode, never attest it.
      if (attach) this.modeVerified = matches(this.mode, true);
      else if (this.sessionId && !matches(this.mode, true)) this.invalidateMode();
    }
    this.info.configOptions = ConfigOption.array().parse(
      options.filter(
        (o) =>
          !this.protectedOptions.has(o.id) &&
          (!this.config.restricted ||
            (o.type === "select" &&
              (o.category === "model" || o.category === "thought_level") &&
              !/(?:mode(?!l)|approval|permissions?|sandbox|trust|yolo|bypass|auto.?review|session)/i.test(
                `${o.id} ${o.category ?? ""}`,
              ))),
      ),
    );
    for (const option of this.info.configOptions) {
      if (option.type !== "select" || option.category !== "model") continue;
      for (const id of this.config.extraModels ?? []) {
        if (
          !option.options.some(
            (o) =>
              o.value === id ||
              (Array.isArray(o.options) &&
                o.options.some(
                  (c) => c && typeof c === "object" && !Array.isArray(c) && c.value === id,
                )),
          )
        )
          option.options.push({ value: id, name: id });
      }
    }
    this.info.models = [];
    this.modelKey = undefined;
    this.emit({ type: "config", configOptions: this.info.configOptions });
    const option = options.find(
      (o) => o.category === "model" && this.info.configOptions.some((c) => c.id === o.id),
    );
    if (option?.type !== "select") return;
    this.modelKey = option.id;
    this.info.models = option.options
      .flatMap((o) => ("options" in o ? o.options : [o]))
      .map((o) => ({ id: o.value, name: o.name }));
    for (const id of this.config.extraModels ?? [])
      if (!this.info.models.some((m) => m.id === id)) this.info.models.push({ id, name: id });
  }
  private async initialize() {
    const claude =
      (this.config.driverId ?? this.config.id) === "claude" && !!this.config.adapterVersion;
    const result = await this.call("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "OliverCode", version: "0.1.0" },
      clientCapabilities: {
        _meta: { terminal_output_delta: true, ...(claude && asyncMeta) },
        session: {
          cursors: {},
          configOptions: { boolean: {} },
          tokenUsage: {},
          ...(this.suggest ? { promptSuggestions: {} } : {}),
        },
        plan: {},
        elicitation: { form: {} },
      },
    });
    if (result.protocolVersion !== 1) throw new AgentError("version_mismatch");
    this.negotiated = claude && supportsAsync(result._meta);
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
      .object({ autoReview: z.boolean().optional(), mcp: z.boolean().optional() })
      .safeParse(result._meta?.olivercode).data;
    const ttl = this.config.env?.CLAUDE_CODE_PROMPT_CACHE_TTL;
    this.info.capabilities = {
      ...(claude && { claudeCache: ttl === "1h" || ttl === "5m" ? ttl : "unknown" }),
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
      autoReview: !this.config.restricted && extensions?.autoReview === true,
      ...(this.config.nativeSuggestions ? { suggestions: true } : {}),
      mcp: !this.config.restricted && (this.config.mcp ?? extensions?.mcp === true),
      compact: false,
      plan: false,
      readOnly: false,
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
    this.loginState(state?.state, state?._meta);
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
  private binding?: ToolBinding;
  bindTools(binding: ToolBinding) {
    this.binding = binding;
  }
  private async setup(mode: AgentMode, settings: Settings = {}) {
    if (mode !== "do") requireFeature(this.info.capabilities[mode]);
    if (
      this.config.modes &&
      (!this.setupOptions || Object.keys(settings).some((k) => this.protectedOptions.has(k)))
    )
      throw new AgentError("unsupported_config");
    this.mode = mode;
    this.modeVerified = false;
    // User choices need preflight validation. Some peers only report them on
    // setup, in which case the scheduler applies them before the first prompt.
    const initial = this.preflight ? settings : {};
    checkSettings(this.info.configOptions, initial);
    const configOptions = [
      ...Object.entries(this.config.modes?.[mode] ?? {}).map(([configId, value]) => ({
        configId,
        value,
      })),
      ...Object.entries(initial).map(([configId, value]) =>
        typeof value === "boolean"
          ? { configId, type: "boolean" as const, value }
          : { configId, value },
      ),
    ];
    const server = this.info.capabilities.mcp
      ? await this.binding?.().catch(() => undefined)
      : undefined;
    const meta = mode === "readOnly" ? this.config.modes?.readOnlyMeta : undefined;
    return {
      cwd: this.cwd,
      mcpServers: server ? [server] : [],
      _meta: this.info.capabilities.claudeCache
        ? claudeSession(meta, this.config.vendor, mode === "do")
        : this.config.kiroMode
          ? { ...meta, kiro: { modeId: this.config.kiroMode } }
          : meta,
      configOptions: configOptions.length ? configOptions : undefined,
    };
  }
  private assertMode() {
    if (this.config.modes && !this.modeVerified)
      throw new AgentError(this.mode === "do" ? "unsupported_config" : "unsupported");
  }
  private attach(
    sessionId: string,
    result: {
      configOptions?: SessionConfigOption[] | null;
      modes?: { currentModeId: string } | null;
    },
  ) {
    // Both pinned peers may silently skip unsupported initial values.
    this.models(result.configOptions, true);
    if (
      this.config.kiroMode &&
      (result.modes?.currentModeId ??
        result.configOptions?.find((option) => option.id === "mode")?.currentValue) !==
        this.config.kiroMode
    )
      throw new AgentError("unsupported_config");
    if (
      result.modes &&
      this.config.modes &&
      result.modes.currentModeId !== this.config.modes[this.mode]?.mode
    )
      this.invalidateMode();
    this.assertMode();
    this.sessionId = z.string().min(1).parse(sessionId);
    this.cursors.clear();
    if (this.earlyCommands?.sessionId === this.sessionId) this.update(this.earlyCommands.update);
    this.earlyCommands = undefined;
    return this.sessionId;
  }
  async newSession(settings: Settings = {}, mode: AgentMode = "do") {
    const result = await this.call("session/new", await this.setup(mode, settings));
    return this.attach(result.sessionId, result);
  }
  async resume(sessionId: string, mode: AgentMode = "do") {
    requireFeature(this.info.capabilities.resume);
    const params = { sessionId, ...(await this.setup(mode)) };
    const result = this.load
      ? await this.call("session/load", params)
      : await this.call("session/resume", params);
    return this.attach(sessionId, result);
  }
  async fork(sessionId: string, cursor: Cursor, mode: AgentMode = "do") {
    requireFeature(this.info.capabilities.fork && cursor.canFork && cursor.anchor);
    const result = await this.call("session/fork", {
      ...(await this.setup(mode)),
      sessionId,
      cursorId: cursor.cursorId,
    });
    return this.attach(result.sessionId, result);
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
      this.assertMode();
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
  async refreshOutput(call: string) {
    if (this.sessionId && !this.stopping)
      await this.commands.refresh(call, this.sessionId, this.config.env?.CLAUDE_CODE_TMPDIR);
  }
  detachCommands() {
    return !this.stopping && this.commands.detach();
  }
  async stopCommand(call: string, id: string) {
    if (!this.negotiated || !this.sessionId || this.stopping) return false;
    return this.commands.stop(call, id, () =>
      this.call("_session/async_task/stop", { sessionId: this.sessionId, asyncTaskId: id }),
    );
  }
  async steer(text: string, attachments?: Attachment[]) {
    requireFeature(this.running && !this.stopping);
    this.assertMode();
    if (reservedCommand(text)) throw new AgentError("unsupported");
    const prompt = blocks(text, attachments, this.cwd, this.info.capabilities);
    if (this.negotiated && this.commands.beginFollowup()) {
      // Acknowledge dispatch now. Waiting for the response here would put
      // the user's words after the reply and could deadlock an approval.
      void this.sendPrompt(prompt).then(
        (reason) => {
          if (reason === "end_turn") this.commands.endFollowup();
          else
            this.commands.failFollowup(
              new AgentError(reason === "cancelled" ? reason : "agent_failed"),
            );
        },
        (error) => this.commands.failFollowup(error),
      );
      return;
    }
    requireFeature(this.info.capabilities.steer);
    const result = await this.call("_session/steering", {
      sessionId: this.sessionId,
      prompt,
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    requireFeature(z.object({ outcome: z.literal("injected") }).safeParse(result).success);
  }
  private sendPrompt(prompt: ReturnType<typeof blocks>) {
    requireFeature(this.sessionId);
    return this.call("session/prompt", { sessionId: this.sessionId, prompt }).then((r) => {
      if (r._meta?.quota) this.emit({ type: "tokens", source: "prompt", quota: r._meta.quota });
      return z
        .enum(["end_turn", "cancelled", "refusal", "max_tokens", "max_turn_requests"])
        .parse(r.stopReason);
    });
  }
  async prompt(text: string, attachments?: Attachment[]) {
    if (!this.sessionId || this.running || this.stopping) throw new Error("not_ready");
    this.assertMode();
    if (reservedCommand(text)) throw new AgentError("unsupported");
    this.exitInterrupted = false;
    this.tools.clear();
    this.manualReviewTools.clear();
    if (this.negotiated) this.commands.prepare(this.child.pid);
    const run = this.sendPrompt(blocks(text, attachments, this.cwd, this.info.capabilities));
    this.running = run;
    let reason = "agent_failed";
    try {
      reason = await run;
      if (reason === "end_turn" && !this.stopping && this.negotiated) {
        await Promise.race([
          this.commands.wait(),
          this.connection.closed.then(() => {
            if (!this.stopping && !this.closing) throw new AgentError("transport_lost");
          }),
        ]);
        if (this.commands.failed) throw new AgentError("agent_failed");
      }
      // The adapter can finish its own reply before its explicitly reported
      // children. Keep the folder and connection until they settle or time out.
      if (reason === "end_turn" && this.background.size && !this.stopping) {
        let timer: NodeJS.Timeout | undefined;
        try {
          await new Promise<void>((resolve, reject) => {
            this.finishedChildren = resolve;
            timer = setTimeout(() => reject(new AgentError("timeout")), 30000);
          });
        } finally {
          clearTimeout(timer);
          this.finishedChildren = undefined;
        }
      }
      if (this.mode !== "do") this.assertMode();
      if (reason === "cancelled" && this.exitInterrupted && !this.stopping) reason = "end_turn";
      return reason;
    } catch (e) {
      if (this.mode !== "do" && !this.modeVerified) throw new AgentError("unsupported");
      if (e instanceof AgentError) reason = e.message;
      throw e;
    } finally {
      if (!this.commands.open || reason !== "end_turn") this.commands.clear();
      this.background.clear();
      this.running = undefined;
      this.cancelAll();
      this.emit({ type: "end", reason: this.stopping ? "cancelled" : reason });
    }
  }
  async stop() {
    this.stopping = true;
    this.commands.clear();
    this.finishedChildren?.();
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
    this.commands.clear();
    this.finishedChildren?.();
    this.shutdown.abort(new AgentError("cancelled"));
    this.cancelAll();
    await nextTick();
    try {
      const pid = this.processId;
      if (this.releaseOwner && pid) {
        const exit = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
        // A background pipeline may have left the adapter's POSIX group.
        await endDescendants(pid, () => !this.processId, exit);
      } else await endTree(this.child);
    } finally {
      await this.releaseOwner?.();
      this.connection.close();
      this.child.stdin.destroy();
      this.child.stdout.destroy();
      this.child.stderr.destroy();
    }
  }
}
