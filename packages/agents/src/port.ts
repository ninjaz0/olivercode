import type {
  AgentCommand,
  AgentStatus,
  Answer,
  Approval,
  Attachment,
  ConfigOption,
  Cursor,
  LoginState,
  NativeHelper,
  Question,
  Quota,
  Settings,
  Step,
  ToolDetails,
  Usage,
} from "@olivercode/contracts";
import type { AgentMode, FailureReason } from "./config.ts";

export type AgentEvent =
  | { type: "command_wait"; waiting: boolean; promptReady: boolean }
  | { type: "background_resume"; asyncTaskId: string }
  | { type: "background_closed" }
  | { type: "output"; toolCallId: string; text: string; append?: boolean }
  | { type: "suggestion"; text?: string }
  | { type: "child_updated"; child: NativeHelper }
  | { type: "commands"; commands: AgentCommand[] }
  | {
      type: "message";
      role: "assistant" | "thought";
      text: string;
      messageId?: string;
      background?: boolean;
    }
  | (ToolDetails & {
      type: "tool";
      toolCallId: string;
      title?: string;
      status?: "pending" | "in_progress" | "completed" | "failed";
    })
  | { type: "config"; configOptions: ConfigOption[] }
  | { type: "plan"; steps: Step[]; planId?: string; markdown?: string; removed?: boolean }
  | { type: "plan_exit"; markdown?: string }
  | { type: "usage"; usage: Usage }
  // Accounting only. A prompt summary overlaps the individual calls.
  | { type: "tokens"; source: "call"; usage: unknown; model?: string | null }
  | { type: "tokens"; source: "prompt"; quota: unknown }
  | { type: "tokens"; source: "session"; usage: Usage }
  | { type: "file"; path: string }
  | { type: "approval"; approval: Approval }
  | { type: "question"; question: Question }
  | { type: "cancel_request"; requestId: string }
  | { type: "quota"; quota: Quota }
  | { type: "login"; login: LoginState }
  | { type: "cursor"; cursor: Cursor }
  | { type: "end"; reason: string };

export type ToolBinding = () => Promise<
  | {
      name: string;
      command: string;
      args: string[];
      env: { name: string; value: string }[];
    }
  | undefined
>;
export interface Agent {
  readonly processId?: number;
  accountDigest?(): string | undefined;
  checkSession?(sessionId: string, approval?: string): string | undefined;
  bindTools?(binding: ToolBinding): void;
  status(): Promise<AgentStatus>;
  login(methodId: string): Promise<void>;
  logout(): Promise<void>;
  newSession(settings?: Settings, mode?: AgentMode): Promise<string>;
  resume(sessionId: string, mode?: AgentMode): Promise<string>;
  fork(sessionId: string, cursor: Cursor, mode?: AgentMode): Promise<string>;
  setModel(modelId: string): Promise<void>;
  setConfig(settings: Settings): Promise<void>;
  prompt(text: string, attachments?: Attachment[]): Promise<string>;
  steer(text: string, attachments?: Attachment[]): Promise<void>;
  review(approval: Approval): Promise<string | undefined>;
  cancelPermission(requestId: string): void;
  approve(requestId: string, optionId: string): void;
  answer(requestId: string, answer: Answer | null, attachments?: Attachment[]): void;
  quota(): Promise<Quota>;
  // Mask this value wherever the program prints it from now on.
  conceal?(value: string): void;
  detachCommands?(): boolean;
  stopCommand?(toolCallId: string, id: string): Promise<boolean>;
  refreshOutput?(toolCallId: string): Promise<void>;
  stop(): Promise<void>;
  close(): Promise<void>;
}
// Only messages already received before stop() may still arrive while draining.
export type AgentSink = (event: AgentEvent, receivedBeforeStop?: boolean) => void;
export type AgentFactory = ((
  cwd: string,
  emit: AgentSink,
  options?: { suggestions?: boolean },
) => Agent) & {
  nativeSuggestions?: boolean;
  label?: string;
  textOnly?: (cwd: string, emit: AgentSink) => Agent;
  grantIdentity?: string;
  modes?: { plan: boolean; readOnly: boolean; keys: ReadonlySet<string> };
};
export class AgentError extends Error {
  readonly resetsAt?: string;
  constructor(
    reason:
      | FailureReason
      | "login_required"
      | "account_changed"
      | "session_lost"
      | "quota_exhausted"
      | "fork_unavailable"
      | "unsupported_image"
      | "unsupported_file"
      | "unsupported_config"
      | "unsupported"
      | "agent_failed"
      | "not_installed"
      | "timeout"
      | "startup_timeout"
      | "cancelled"
      | "version_mismatch",
    resetsAt?: string,
  ) {
    super(reason);
    this.resetsAt = resetsAt;
  }
}
export function initialStatus(agentId: string, name?: string): AgentStatus {
  return {
    agentId,
    ...(name && { name }),
    installed: null,
    login: "unknown",
    loginMethods: [],
    models: [],
    configOptions: [],
    capabilities: {
      image: false,
      file: false,
      embeddedContext: false,
      resume: false,
      fork: false,
      steer: false,
      quota: false,
      authStatus: false,
      logout: false,
      autoReview: false,
      compact: false,
      plan: false,
      readOnly: false,
    },
  };
}

// Some peers trim after the slash and compare case-insensitively.
export function reservedCommand(text: string) {
  return /^\s*\/\s*(?:goal|plan)(?:\s|$)/i.test(text);
}

export function availableCommand(command: AgentCommand) {
  return (
    !!command.name.trim() && !reservedCommand(`/${command.name}`) && !reservedCommand(command.name)
  );
}

// Use only values advertised by this agent, including options nested in groups.
export function checkSettings(options: ConfigOption[], settings: Settings) {
  for (const [id, value] of Object.entries(settings)) {
    const option = options.find((o) => o.id === id);
    const valid =
      option?.type === "boolean"
        ? typeof value === "boolean"
        : option?.options.some((o) =>
            typeof o.group === "string" && Array.isArray(o.options)
              ? o.options.some(
                  (c) =>
                    typeof c === "object" && c !== null && !Array.isArray(c) && c.value === value,
                )
              : o.value === value,
          );
    if (!valid) throw new AgentError("unsupported_config");
  }
}
