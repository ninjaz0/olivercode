import type {
  AgentStatus,
  Answer,
  Approval,
  Cursor,
  LoginState,
  Question,
  Quota,
} from "@olivercode/contracts";

export type AgentEvent =
  | { type: "message"; role: "assistant" | "thought"; text: string; messageId?: string }
  | {
      type: "tool";
      toolCallId: string;
      title?: string;
      status?: "pending" | "in_progress" | "completed" | "failed";
      paths?: string[];
    }
  | { type: "file"; path: string }
  | { type: "approval"; approval: Approval }
  | { type: "question"; question: Question }
  | { type: "cancel_request"; requestId: string }
  | { type: "quota"; quota: Quota }
  | { type: "login"; login: LoginState }
  | { type: "cursor"; cursor: Cursor }
  | { type: "end"; reason: string };

export interface Agent {
  status(): Promise<AgentStatus>;
  login(methodId: string): Promise<void>;
  logout(): Promise<void>;
  newSession(): Promise<string>;
  resume(sessionId: string): Promise<string>;
  fork(sessionId: string, cursor: Cursor): Promise<string>;
  setModel(modelId: string): Promise<void>;
  prompt(text: string): Promise<string>;
  steer(text: string): Promise<void>;
  approve(requestId: string, optionId: string): void;
  answer(requestId: string, answer: Answer | null): void;
  quota(): Promise<Quota>;
  stop(): Promise<void>;
  close(): Promise<void>;
}
export type AgentFactory = (cwd: string, emit: (event: AgentEvent) => void) => Agent;
export class AgentError extends Error {
  readonly resetsAt?: string;
  constructor(
    reason:
      | "login_required"
      | "quota_exhausted"
      | "unsupported"
      | "agent_failed"
      | "not_installed"
      | "timeout"
      | "version_mismatch",
    resetsAt?: string,
  ) {
    super(reason);
    this.resetsAt = resetsAt;
  }
}
export function initialStatus(agentId: string): AgentStatus {
  return {
    agentId,
    installed: null,
    login: "unknown",
    loginMethods: [],
    models: [],
    capabilities: {
      resume: false,
      fork: false,
      steer: false,
      quota: false,
      authStatus: false,
      logout: false,
    },
  };
}
