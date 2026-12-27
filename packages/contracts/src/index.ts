// JSON only. All timestamps except vendor resetsAt are Unix milliseconds.
// Sequence numbers belong to one engine database, across all tasks.
import { z } from "zod";

export * from "./app.ts";
export * from "./files.ts";
export * from "./service.ts";
export * from "./settings.ts";
export * from "./setup.ts";
export * from "./shell.ts";
export * from "./terminal.ts";
export * from "./tools.ts";

import { PermissionMode } from "./settings.ts";

const id = z.string().min(1);
const text = z.string().refine((s) => s.trim().length > 0);
const time = z.int().nonnegative();
const resetTime = z.iso.datetime({ offset: true });
export const TaskState = z.enum([
  "queued",
  "running",
  "awaiting_approval",
  "awaiting_answer",
  "completed",
  "stopped",
  "failed",
  "quota_exhausted",
  "interrupted",
  "login_required",
]);
export type TaskState = z.infer<typeof TaskState>;
export const Attachment = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("image"),
    mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i),
    data: z.base64().min(1),
  }),
  z.strictObject({ type: z.literal("file"), path: id }),
]);
export type Attachment = z.infer<typeof Attachment>;
const attachments = z.array(Attachment).optional();
export const Settings = z.record(id, z.union([id, z.boolean()]));
export type Settings = z.infer<typeof Settings>;
const optionBase = {
  id,
  name: z.string(),
  description: z.string().nullish(),
  category: z.string().nullish(),
};
const choice = z
  .object({ value: id, name: z.string(), description: z.string().nullish() })
  .catchall(z.json());
const group = z
  .object({ group: id, name: z.string(), options: z.array(choice) })
  .catchall(z.json());
export const ConfigOption = z.discriminatedUnion("type", [
  z
    .object({
      ...optionBase,
      type: z.literal("select"),
      currentValue: z.string(),
      options: z.array(z.union([group, choice])),
    })
    .catchall(z.json()),
  z
    .object({ ...optionBase, type: z.literal("boolean"), currentValue: z.boolean() })
    .catchall(z.json()),
]);
export type ConfigOption = z.infer<typeof ConfigOption>;
export const Step = z.object({
  content: z.string(),
  status: z.enum(["pending", "in_progress", "completed"]),
  priority: z.enum(["low", "medium", "high"]),
  // Filled in by the engine when a step starts and finishes. Adapters send neither.
  startedAt: time.optional(),
  endedAt: time.optional(),
});
export type Step = z.infer<typeof Step>;
export const Usage = z.object({
  used: time,
  size: time,
  cost: z.object({ amount: z.number(), currency: id }).nullish(),
  cumulativeUsage: z.record(z.string(), z.json()).nullish(),
});
export type Usage = z.infer<typeof Usage>;
export const Capabilities = z.object({
  resume: z.boolean(),
  steer: z.boolean(),
  fork: z.boolean(),
  quota: z.boolean(),
  logout: z.boolean(),
  authStatus: z.boolean(),
  image: z.boolean().default(false),
  file: z.boolean().default(false),
  embeddedContext: z.boolean().default(false),
  // The adapter has its own review mode that can back PermissionMode "auto".
  autoReview: z.boolean().default(false),
  compact: z.boolean().default(false),
});
export type Capabilities = z.infer<typeof Capabilities>;
export const LoginState = z.enum(["unknown", "authenticated", "unauthenticated", "not_required"]);
export type LoginState = z.infer<typeof LoginState>;
const named = z.object({ id, name: z.string() });
export const AgentStatus = z.object({
  agentId: id,
  // What the user called an AI they added. Built-in ones are named by the UI.
  name: z.string().optional(),
  installed: z.boolean().nullable(),
  version: id.optional(),
  login: LoginState,
  loginMethods: z.array(named),
  models: z.array(named),
  configOptions: z.array(ConfigOption).default([]),
  capabilities: Capabilities,
});
export type AgentStatus = z.infer<typeof AgentStatus>;
const meter = z.object({
  meterId: id,
  label: z.string().nullish(),
  usedPercent: z.number().nullish(),
  used: z.number().nullish(),
  limit: z.number().nullish(),
  remaining: z.number().nullish(),
  unit: z.string().nullish(),
  window: z.string().nullish(),
  resetsAt: resetTime.nullish(),
  status: id.nullish(),
});
export const Quota = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unknown") }),
  z.object({
    kind: z.literal("known"),
    pools: z
      .array(
        z.object({
          poolId: id,
          label: z.string().nullish(),
          state: id.nullish(),
          meters: z.array(meter),
        }),
      )
      .min(1),
  }),
]);
export type Quota = z.infer<typeof Quota>;

export const PermissionOption = z.object({ optionId: id, name: z.string(), kind: id });
export type PermissionOption = z.infer<typeof PermissionOption>;
const request = {
  requestId: id,
  toolCallId: id.optional(),
  status: z.enum(["pending", "answered", "cancelled"]),
};
export const RAW_INPUT_LIMIT = 16384;
export const ToolDetails = z.object({
  toolKind: id.optional(),
  command: z.string().optional(),
  paths: z.array(id).default([]),
  diffs: z
    .array(z.object({ path: id, oldText: z.string().nullish(), newText: z.string() }))
    .default([]),
  rawInput: z.string().max(RAW_INPUT_LIMIT).optional(),
  rawInputTruncated: z.boolean().default(false),
  detailsMissing: z.boolean().default(true),
});
export type ToolDetails = z.infer<typeof ToolDetails>;
export const Approval = z.object({
  ...request,
  ...ToolDetails.shape,
  title: z.string(),
  options: z.array(PermissionOption),
  selected: id.optional(),
  // Answered by the task's permission mode instead of the user.
  automatic: z.boolean().optional(),
});
export type Approval = z.infer<typeof Approval>;
export const Answer = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
);
export type Answer = z.infer<typeof Answer>;
export const Question = z.object({
  ...request,
  message: z.string(),
  schema: z.record(z.string(), z.json()),
  answer: Answer.optional(),
});
export type Question = z.infer<typeof Question>;
export const Cursor = z.object({
  cursorId: id,
  canFork: z.boolean(),
  anchor: z.record(z.string(), z.json()).optional(),
});
export type Cursor = z.infer<typeof Cursor>;
export const Divider = z.enum(["agent_changed", "context_cleared", "context_compacted"]);
export type Divider = z.infer<typeof Divider>;
const entry = { entryId: id, taskId: id, turnId: id, at: time };
export const Entry = z.discriminatedUnion("kind", [
  z.object({
    ...entry,
    kind: z.literal("message"),
    role: z.enum(["user", "assistant", "thought", "steering"]),
    text: z.string(),
    messageId: id.optional(),
    attachments,
  }),
  z.object({
    ...entry,
    kind: z.literal("tool"),
    ...ToolDetails.shape,
    startedAt: time.optional(),
    endedAt: time.optional(),
    toolCallId: id,
    title: z.string(),
    status: z.enum(["pending", "in_progress", "completed", "failed", "cancelled"]),
  }),
  z.object({ ...entry, kind: z.literal("approval"), approval: Approval }),
  z.object({ ...entry, kind: z.literal("question"), question: Question }),
  z.object({ ...entry, kind: z.literal("cursor"), cursor: Cursor }),
  z.object({ ...entry, kind: z.literal("file"), path: id }),
  z.object({
    ...entry,
    kind: z.literal("plan"),
    steps: z.array(Step),
    planId: id.optional(),
    markdown: z.string().optional(),
    removed: z.boolean().optional(),
  }),
  z.object({ ...entry, kind: z.literal("usage"), usage: Usage }),
  z.object({
    ...entry,
    kind: z.literal("divider"),
    divider: Divider,
    // An agent change reset a non-default permission mode to ask.
    permissionReset: z.boolean().optional(),
    agentId: id.optional(),
    modelId: id.optional(),
  }),
]);
export type Entry = z.infer<typeof Entry>;

export const Skip = z.object({
  path: id,
  reason: z.enum(["ignored", "too_large", "unreadable", "unsupported", "unsafe_path"]),
});
export type Skip = z.infer<typeof Skip>;
export const Change = z.object({
  path: id,
  oldPath: id.optional(),
  kind: z.enum(["added", "modified", "deleted", "renamed"]),
  binary: z.boolean(),
  additions: time.optional(),
  deletions: time.optional(),
  beforeMode: z.string().optional(),
  afterMode: z.string().optional(),
});
export type Change = z.infer<typeof Change>;
export const Changes = z.object({ changes: z.array(Change), skipped: z.array(Skip) });
export type Changes = z.infer<typeof Changes>;
// A missing side means the path did not exist. Binary contents are base64.
export const FileDiff = z.object({
  change: Change,
  before: z.string().optional(),
  after: z.string().optional(),
});
export type FileDiff = z.infer<typeof FileDiff>;
export const UndoCandidate = z.object({
  path: id,
  oldPath: id.optional(),
  canUndo: z.boolean(),
  modified: z.boolean(),
  undone: z.boolean(),
  reason: z.enum(["unavailable", "already_undone", "unsafe_path"]).optional(),
});
export type UndoCandidate = z.infer<typeof UndoCandidate>;
export const SnapshotProgress = z.object({
  phase: z.enum(["before", "after", "recovery", "backup"]),
  files: time,
  bytes: time,
  cached: time,
  done: z.boolean(),
});
export type SnapshotProgress = z.infer<typeof SnapshotProgress>;
const identity = { taskId: id, turnId: id };
export const Turn = z.object({
  ...identity,
  state: TaskState,
  startedAt: time,
  endedAt: time.optional(),
  sessionId: id.optional(),
  before: id.optional(),
  after: id.optional(),
  // When the "before" snapshot was finished, shown as "10:19 已备份".
  backedUpAt: time.optional(),
  reason: z.string().optional(),
  resetsAt: resetTime.optional(),
  undone: z.boolean(),
  undonePaths: z.array(id).default([]),
  canRedo: z.boolean().default(false),
  mayIncludeUserChanges: z.boolean().default(false),
  usage: Usage.optional(),
  steps: z.array(Step).optional(),
  skipped: z.array(Skip),
});
export type Turn = z.infer<typeof Turn>;
// "active" is the normal list. The other boxes only change where a task is listed.
export const TaskBox = z.enum(["active", "snoozed", "settled", "archived"]);
export type TaskBox = z.infer<typeof TaskBox>;
export const AgentCommand = z.object({ name: id, description: z.string().default("") });
export type AgentCommand = z.infer<typeof AgentCommand>;
// next_step: deliver at the next safe point if the adapter can steer, else after this turn.
// now: steer at once if possible, else stop the turn and send as the next one.
export const QueuedMessage = z.object({
  queueId: id,
  taskId: id,
  at: time,
  text,
  attachments,
  when: z.enum(["next_step", "now"]),
  // Set after a stop, failure or restart. Nothing is sent until the user acts.
  paused: z.boolean().default(false),
});
export type QueuedMessage = z.infer<typeof QueuedMessage>;
export const Group = z.object({ groupId: id, name: text, createdAt: time });
export type Group = z.infer<typeof Group>;
export const ProjectAction = z.strictObject({
  actionId: id,
  name: text,
  command: text,
  openPreview: z.boolean().default(false),
});
export type ProjectAction = z.infer<typeof ProjectAction>;
export const Task = z.object({
  taskId: id,
  projectDir: id,
  title: z.string().default(""),
  pinned: z.boolean().default(false),
  unread: z.boolean().default(false),
  configOptions: z.array(ConfigOption).default([]),
  settings: Settings.default({}),
  workDir: id,
  agentId: id,
  modelId: id.optional(),
  state: TaskState,
  turnId: id,
  createdAt: time,
  updatedAt: time,
  sessionId: id.optional(),
  resetsAt: resetTime.optional(),
  quota: Quota,
  reason: z.string().optional(),
  permission: PermissionMode.default("ask"),
  box: TaskBox.default("active"),
  wakeAt: time.optional(),
  wakeOnQuota: z.boolean().default(false),
  // The user asked for this one task to continue by itself when its quota resets.
  autoResume: z.boolean().default(false),
  groupId: id.optional(),
  folderMissing: z.boolean().default(false),
  commands: z.array(AgentCommand).default([]),
  // The task ahead of this one in the same folder, set only while queued.
  waitingFor: id.optional(),
  // Short facts for lists, kept by the engine so a list never has to load conversations.
  progress: z.object({ current: time, total: time, label: z.string() }).optional(),
  pending: z.string().optional(),
  // Set while the request in "pending" does not say what it will do. The UI words it.
  pendingUnclear: z.enum(["command", "action"]).optional(),
  // True only while the snapshot before a turn is being taken.
  backingUp: z.boolean().optional(),
  summary: z.object({ files: time, additions: time, deletions: time }).optional(),
  startedAt: time.optional(),
  endedAt: time.optional(),
});
export type Task = z.infer<typeof Task>;
export const Conversation = z.object({
  task: Task,
  turns: z.array(Turn),
  entries: z.array(Entry),
  queue: z.array(QueuedMessage).default([]),
});
export type Conversation = z.infer<typeof Conversation>;

const command = { commandId: id };
const taskCommand = { ...command, taskId: id };
const agentCommand = { ...command, projectDir: id.optional(), agentId: id };
export const Command = z.discriminatedUnion("type", [
  z.strictObject({ ...command, type: z.literal("trust"), projectDir: id }),
  z.strictObject({ ...agentCommand, type: z.literal("inspect") }),
  z.strictObject({ ...agentCommand, type: z.literal("login"), methodId: id }),
  // Stops waiting for a sign-in in progress. An account that is signed in stays signed in.
  // Done even when that sign-in already ended, so closing the dialog never reports a failure.
  z.strictObject({ ...command, type: z.literal("cancel_login"), loginCommandId: id }),
  z.strictObject({ ...agentCommand, type: z.literal("logout") }),
  z.strictObject({ ...agentCommand, type: z.literal("refresh_quota") }),
  z.strictObject({
    ...agentCommand,
    type: z.literal("create"),
    projectDir: id,
    attachments,
    settings: Settings.optional(),
    title: text.optional(),
    taskId: id,
    text,
    modelId: id.optional(),
    permission: PermissionMode.optional(),
    groupId: id.optional(),
    // From tools.prepare. The engine copies those files in after the first snapshot,
    // so undoing the turn removes them again.
    seedId: id.optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("continue"), text: text.optional() }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("send"),
    attachments,
    settings: Settings.optional(),
    text,
  }),
  z.strictObject({ ...taskCommand, type: z.literal("steer"), attachments, text }),
  z.strictObject({ ...taskCommand, type: z.literal("stop") }),
  z.strictObject({ ...taskCommand, type: z.literal("approve"), requestId: id, optionId: id }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("answer"),
    requestId: id,
    answer: Answer.nullable(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("fork"), cursorId: id, newTaskId: id, text }),
  z.strictObject({ ...taskCommand, type: z.literal("set_config"), settings: Settings }),
  z.strictObject({ ...taskCommand, type: z.literal("rename"), title: text }),
  z.strictObject({ ...taskCommand, type: z.literal("pin"), pinned: z.boolean() }),
  z.strictObject({ ...taskCommand, type: z.literal("mark_read"), unread: z.boolean() }),
  z.strictObject({ ...taskCommand, type: z.literal("delete") }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("enqueue"),
    queueId: id,
    text,
    attachments,
    when: z.enum(["next_step", "now"]),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("edit_queued"),
    queueId: id,
    text,
    attachments,
  }),
  z.strictObject({ ...taskCommand, type: z.literal("remove_queued"), queueId: id }),
  z.strictObject({ ...taskCommand, type: z.literal("send_queued"), queueId: id }),
  // Same task and history, new adapter session with a bounded summary of what came before.
  z.strictObject({
    ...taskCommand,
    type: z.literal("switch_agent"),
    agentId: id,
    modelId: id.optional(),
    settings: Settings.optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("clear_context") }),
  z.strictObject({ ...taskCommand, type: z.literal("compact") }),
  // Drops the user message `entryId` and everything after it. With `files`, conflicts work as in undo.
  z.strictObject({
    ...taskCommand,
    type: z.literal("rewind"),
    entryId: id,
    files: z.boolean(),
    overwrite: z.array(id).optional(),
    confirmMixedChanges: z.boolean().optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("set_permission"),
    permission: PermissionMode,
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("set_box"),
    box: TaskBox,
    wakeAt: time.optional(),
    wakeOnQuota: z.boolean().optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("set_auto_resume"), enabled: z.boolean() }),
  z.strictObject({ ...taskCommand, type: z.literal("set_group"), groupId: id.nullable() }),
  // scope "folder" moves every task that used the old path.
  z.strictObject({
    ...taskCommand,
    type: z.literal("relocate"),
    projectDir: id,
    scope: z.enum(["task", "folder"]),
  }),
  z.strictObject({ ...command, type: z.literal("save_group"), groupId: id, name: text }),
  z.strictObject({ ...command, type: z.literal("delete_group"), groupId: id }),
  z.strictObject({
    ...command,
    type: z.literal("save_project"),
    projectDir: id,
    pinned: z.boolean().optional(),
    actions: z.array(ProjectAction).max(50).optional(),
  }),
  z.strictObject({ ...command, type: z.literal("untrust"), projectDir: id }),
  z.strictObject({ ...command, type: z.literal("cleanup") }),
  // Use the conflicts from the previous receipt and a NEW commandId to confirm.
  z.strictObject({
    ...taskCommand,
    type: z.literal("undo"),
    paths: z.array(id).min(1).optional(),
    confirmMixedChanges: z.boolean().optional(),
    turnId: id,
    overwrite: z.array(id).optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("redo"),
    turnId: id,
    overwrite: z.array(id).optional(),
  }),
  z.strictObject({
    ...command,
    type: z.literal("recover"),
    projectDir: id,
    direction: z.enum(["finish", "rollback"]),
  }),
]);
export type Command = z.infer<typeof Command>;
export const SearchHit = z.object({
  taskId: id,
  entryId: id.optional(),
  title: z.string(),
  snippet: z.string(),
  at: time,
});
export type SearchHit = z.infer<typeof SearchHit>;
export const Query = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("tasks") }),
  z.strictObject({
    type: z.literal("search"),
    text,
    limit: z.int().min(1).max(200).optional(),
  }),
  // The whole task: before its first kept turn, after its last one.
  z.strictObject({ type: z.literal("task_changes"), taskId: id }),
  z.strictObject({ type: z.literal("task_diff"), taskId: id, path: id }),
  z.strictObject({ type: z.literal("projects") }),
  z.strictObject({ type: z.literal("groups") }),
  z.strictObject({ type: z.literal("storage") }),
  z.strictObject({ type: z.literal("conversation"), taskId: id }),
  z.strictObject({ type: z.literal("changes"), ...identity }),
  z.strictObject({ type: z.literal("undo_preview"), ...identity }),
  z.strictObject({ type: z.literal("diff"), ...identity, path: id }),
  z.strictObject({
    type: z.literal("events"),
    after: time,
    limit: z.int().min(1).max(1000).optional(),
  }),
  z.strictObject({ type: z.literal("project"), projectDir: id }),
  z.strictObject({ type: z.literal("agents") }),
]);
export type Query = z.infer<typeof Query>;
export const Request = z.union([Command, Query]);
export type Request = z.infer<typeof Request>;
export const Receipt = z.object({
  type: z.literal("receipt"),
  commandId: id,
  status: z.enum(["accepted", "done", "conflict", "failed", "interrupted"]),
  conflicts: z.array(id).optional(),
  error: z.string().optional(),
  taskId: id.optional(),
});
export type Receipt = z.infer<typeof Receipt>;
const agent = { status: AgentStatus, quota: Quota };
const project = {
  projectDir: id,
  trusted: z.boolean(),
  recoveryPending: z.boolean(),
  pinned: z.boolean().default(false),
  missing: z.boolean().default(false),
  actions: z.array(ProjectAction).default([]),
  lastUsedAt: time.optional(),
};
export const Project = z.object(project);
export type Project = z.infer<typeof Project>;
const event = { seq: time, at: time };
export const EngineEvent = z.discriminatedUnion("type", [
  z.object({ ...event, type: z.literal("task"), task: Task }),
  z.object({ ...event, type: z.literal("task_deleted"), taskId: id }),
  z.object({
    ...event,
    type: z.literal("snapshot_progress"),
    ...identity,
    progress: SnapshotProgress,
  }),
  z.object({ ...event, type: z.literal("turn"), turn: Turn }),
  z.object({ ...event, type: z.literal("entry"), entry: Entry }),
  z.object({ ...event, type: z.literal("agent"), ...agent }),
  z.object({ ...event, type: z.literal("agent_removed"), agentId: id }),
  z.object({ ...event, type: z.literal("project"), ...project }),
  z.object({ ...event, type: z.literal("receipt"), receipt: Receipt }),
  // The task's complete queue, in order.
  z.object({
    ...event,
    type: z.literal("queue"),
    taskId: id,
    messages: z.array(QueuedMessage),
  }),
  z.object({ ...event, type: z.literal("entries_removed"), taskId: id, entryIds: z.array(id) }),
  z.object({ ...event, type: z.literal("group"), group: Group }),
  z.object({ ...event, type: z.literal("group_deleted"), groupId: id }),
]);
export type EngineEvent = z.infer<typeof EngineEvent>;
export const Response = z.discriminatedUnion("type", [
  Receipt,
  z.object({ type: z.literal("tasks"), tasks: z.array(Task) }),
  z.object({ type: z.literal("conversation"), ...Conversation.shape }),
  z.object({ type: z.literal("changes"), ...Changes.shape }),
  z.object({ type: z.literal("diff"), ...FileDiff.shape }),
  z.object({
    type: z.literal("events"),
    events: z.array(EngineEvent),
    resetRequired: z.boolean(),
    latestSeq: time,
  }),
  z.object({
    type: z.literal("undo_preview"),
    files: z.array(UndoCandidate),
    requiresConfirmation: z.boolean(),
  }),
  z.object({ type: z.literal("project"), ...project }),
  z.object({ type: z.literal("agents"), agents: z.array(z.object(agent)) }),
  z.object({ type: z.literal("search"), hits: z.array(SearchHit) }),
  z.object({ type: z.literal("task_changes"), ...Changes.shape }),
  z.object({ type: z.literal("task_diff"), ...FileDiff.shape }),
  z.object({ type: z.literal("projects"), projects: z.array(Project) }),
  z.object({ type: z.literal("groups"), groups: z.array(Group) }),
  z.object({
    type: z.literal("storage"),
    snapshotBytes: time,
    databaseBytes: time,
    oldestSnapshotAt: time.optional(),
  }),
]);
export type Response = z.infer<typeof Response>;
export interface EnginePort {
  request(message: Request): Promise<Response>;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}
