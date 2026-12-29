// JSON only. All timestamps except vendor resetsAt are Unix milliseconds.
// Sequence numbers belong to one engine database, across all tasks.
import { z } from "zod";

import { ContextInfo, ContextQuery } from "./context.ts";

export * from "./cache.ts";
export * from "./capture.ts";
export * from "./connect.ts";
export * from "./context.ts";

import { DraftExchange, DraftResult } from "./drafts.ts";
import { Transfer } from "./transfer.ts";

export * from "./transfer.ts";

import { ScheduledDelivery } from "./schedules.ts";

export * from "./app.ts";
export * from "./appearance.ts";
export * from "./balances.ts";
export * from "./computers.ts";
export * from "./delegates.ts";
export * from "./devices.ts";
export * from "./drafts.ts";
export * from "./files.ts";
export * from "./flow-service.ts";
export * from "./flows.ts";
export * from "./forge.ts";
export * from "./git.ts";
export * from "./health.ts";
export * from "./issues.ts";
export * from "./local.ts";
export * from "./outside.ts";
export * from "./project-settings.ts";
export * from "./remote.ts";
export * from "./render.ts";
export * from "./schedules.ts";
export * from "./secrets.ts";
export * from "./service.ts";
export * from "./settings.ts";
export * from "./setup.ts";
export * from "./shell.ts";
export * from "./speech.ts";
export * from "./terminal.ts";
export * from "./text.ts";
export * from "./text-services.ts";
export * from "./tools.ts";
export * from "./usage.ts";
export * from "./vaults.ts";

import { ChildLink, NativeHelper, ToolScope } from "./delegates.ts";
import { Visual } from "./render.ts";
import { SecretRequest } from "./secrets.ts";
import { PermissionMode, TextPurpose } from "./settings.ts";
import { actionOptions, canSaveAction } from "./terminal.ts";
import { TextIssue } from "./text-services.ts";
import { UsageFilter } from "./usage.ts";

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
  claudeCache: z.enum(["5m", "1h", "unknown"]).optional(),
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
  // The adapter has its own planning mode: it reads, writes a plan and changes nothing.
  plan: z.boolean().default(false),
  mcp: z.boolean().optional(),
  // The adapter can hold a whole session to reading. Side questions need it.
  readOnly: z.boolean().default(false),
  textOnly: z.boolean().optional(),
  suggestions: z.boolean().optional(),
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
    plan: id.optional(),
    pools: z
      .array(
        z.object({
          poolId: id,
          modelIds: z.array(id).optional(),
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
  backgroundCommand: z
    .object({
      id,
      state: z.enum(["running", "paused", "completed", "failed", "stopped"]),
      canStop: z.boolean(),
      port: z.int().min(1).max(65535).optional(),
      family: z.union([z.literal(4), z.literal(6)]).optional(),
    })
    .optional(),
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
  desktopOnly: z.boolean().optional(),
  ...request,
  ...ToolDetails.shape,
  // The local gateway can show the entire 24 KiB request. Other tool details keep their own cap.
  rawInput: z
    .string()
    .max(24 * 1024)
    .optional(),
  title: z.string(),
  options: z.array(PermissionOption),
  selected: id.optional(),
  // Only the engine can set this. A vendor option is never an OliverCode grant.
  scope: ToolScope.optional(),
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
  accepts: z.object({ files: z.boolean(), images: z.boolean() }).optional(),
  attachments,
});
export type Question = z.infer<typeof Question>;
export const Cursor = z.object({
  cursorId: id,
  canFork: z.boolean(),
  anchor: z.record(z.string(), z.json()).optional(),
});
export type Cursor = z.infer<typeof Cursor>;
export const Divider = z.enum([
  "agent_changed",
  "context_cleared",
  "context_compacted",
  "session_disconnected",
]);
export type Divider = z.infer<typeof Divider>;
const entry = { entryId: id, taskId: id, turnId: id, at: time };
export const Entry = z.discriminatedUnion("kind", [
  z.object({
    ...entry,
    kind: z.literal("message"),
    role: z.enum(["user", "assistant", "thought", "steering"]),
    text: z.string(),
    messageId: id.optional(),
    background: z.boolean().optional(),
    scheduleRunId: id.optional(),
    sentByApp: id.optional(),
    visual: Visual.optional(),
    appRef: z.uuid().optional(),
    attachments,
  }),
  z.object({
    ...entry,
    kind: z.literal("tool"),
    ...ToolDetails.shape,
    // After retention cleanup only the paths and source line counts remain.
    trimmed: z.boolean().optional(),
    diffLines: z
      .array(z.object({ path: id, oldLines: time.optional(), newLines: time }))
      .optional(),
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
  fingerprint: id.optional(),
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
  // A copy being prepared uses the existing before phase, independently of backups.
  copying: z.boolean().optional(),
  files: time,
  bytes: time,
  cached: time,
  done: z.boolean(),
});
export type SnapshotProgress = z.infer<typeof SnapshotProgress>;
const identity = { taskId: id, turnId: id };
// plan: read and write a plan, change nothing. do: the normal way of working.
export const TurnMode = z.enum(["do", "plan"]);
export type TurnMode = z.infer<typeof TurnMode>;
// Repeated means two recent attempts in the same working directory failed
// for size or time. Other errors still fail the turn.
const BackupSkipped = z.enum(["user", "timeout", "too_large", "repeated"]);
export const Turn = z.object({
  outsideRequest: id.optional(),
  ...identity,
  mode: TurnMode.default("do"),
  // Which round of the task's goal this turn was. Absent for turns the user started.
  goalRound: z.int().positive().optional(),
  helperNotice: z.boolean().optional(),
  // The user asked only to be told about something worth telling, and there was nothing.
  nothingToReport: z.boolean().optional(),
  state: TaskState,
  startedAt: time,
  endedAt: time.optional(),
  // Prompt completion time. Excludes process cleanup and the final snapshot.
  agentEndedAt: time.optional(),
  sessionId: id.optional(),
  before: id.optional(),
  after: id.optional(),
  // When the "before" snapshot was finished, shown as "10:19 已备份".
  backedUpAt: time.optional(),
  // This turn deliberately ran without an undo point.
  noBackup: z.boolean().optional(),
  backupSkipped: BackupSkipped.optional(),
  reason: z.string().optional(),
  resetsAt: resetTime.optional(),
  undone: z.boolean(),
  undonePaths: z.array(id).default([]),
  canRedo: z.boolean().default(false),
  mayIncludeUserChanges: z.boolean().default(false),
  usage: Usage.optional(),
  cache: z.object({ warm: z.boolean(), missed: z.boolean() }).optional(),
  scheduledContinuation: z.literal(true).optional(),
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
  scheduled: ScheduledDelivery.optional(),
  taskId: id,
  at: time,
  text,
  attachments,
  when: z.enum(["next_step", "next_turn", "now", "interrupt"]),
  targetTurnId: id.optional(),
  // Set after a stop, failure or restart. Nothing is sent until the user acts.
  paused: z.boolean().default(false),
  uncertain: z.boolean().optional(),
});
export type QueuedMessage = z.infer<typeof QueuedMessage>;
export const Group = z.object({
  groupId: id,
  name: text,
  createdAt: time,
  manualOrder: time.optional(),
});
export type Group = z.infer<typeof Group>;
export const ProjectAction = z.strictObject({
  actionId: id,
  name: text,
  command: text,
  openPreview: z.boolean().default(false),
  ...actionOptions,
});
export type ProjectAction = z.infer<typeof ProjectAction>;
// "Keep going until this is true." The engine starts the next round, never the adapter.
export const Goal = z.object({
  text,
  // Rounds finished so far, and where it stops asking for more.
  round: time,
  maxRounds: z.int().min(1).max(50),
  // stuck: two rounds in a row changed nothing. limit: maxRounds was reached.
  state: z.enum(["active", "paused", "met", "stuck", "limit"]),
});
export type Goal = z.infer<typeof Goal>;
// Where the task works. A copy starts as the folder is now, including unsaved Git changes.
// worktree: a Git worktree on its own branch. files: a plain copy, for folders without Git.
const PutBackRecord = z.object({
  id,
  taskId: id,
  batchId: id.optional(),
  peers: z.array(id).optional(),
  at: time,
  written: time,
  partial: z.boolean(),
  settled: z.array(id),
  unchangedPeers: z.array(id),
});
export type PutBackRecord = z.infer<typeof PutBackRecord>;
const PickPeer = z.object({ taskId: id, turnId: id, updatedAt: time });
const CachePreview = z.object({ version: id, files: z.array(id), bytes: time });
const CopyRestore = z.object({
  cause: z.enum(["removed", "offline", "moved", "lost", "changed", "found", "interrupted"]),
  action: z.enum(["reconnect", "snapshot", "none"]),
  version: id,
  path: id,
  tasks: time,
  snapshot: id.optional(),
  savedAt: time.optional(),
  files: time,
  skipped: z.array(id),
  stage: z.enum(["folder", "files", "verify"]).optional(),
});
export type CopyRestore = z.infer<typeof CopyRestore>;
export const ProjectAdvice = z.object({
  icon: z.enum(["folder", "web", "spark", "term", "branch", "img", "cube"]).optional(),
  place: z.enum(["folder", "copy"]).optional(),
});
export type ProjectAdvice = z.infer<typeof ProjectAdvice>;
export const RepositoryChoice = z.strictObject({ root: id, base: id.optional() });
export const RepositorySet = z.strictObject({
  selected: z.array(RepositoryChoice).max(128),
  shared: z.boolean(),
});
export type RepositorySet = z.infer<typeof RepositorySet>;
export const ProjectRepository = z.object({
  root: id,
  path: z.string(),
  current: id.optional(),
  branches: z.array(id),
  unavailable: z.boolean().optional(),
  external: z.boolean().optional(),
});
export type ProjectRepository = z.infer<typeof ProjectRepository>;
export const Workspace = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder") }),
  z.object({
    kind: z.literal("copy"),
    method: z.enum(["worktree", "files"]),
    state: z.enum(["preparing", "ready", "removed", "missing"]),
    branch: id.optional(),
    // The branch or commit the copy was made from.
    base: id.optional(),
    // Top-level names left out because Git ignores them, such as node_modules.
    leftOut: z.array(id).default([]),
    // A cancelled repository attachment may have been edited during the interruption.
    recoveredRepositories: z.array(id).optional(),
    repositories: z.array(ProjectRepository).optional(),
    // Set after put_back, cleared when the copy changes again or the put back is undone.
    putBackAt: time.optional(),
    lastPutBack: PutBackRecord.optional(),
    canUndoPutBack: z.boolean().default(false),
  }),
]);
export type Workspace = z.infer<typeof Workspace>;
export const Task = z.object({
  createdByApp: id.optional(),
  taskId: id,
  projectDir: id,
  title: z.string().default(""),
  sidebarRevision: time.optional(),
  pinnedAt: time.optional(),
  titleEdited: z.boolean().optional(),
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
  manualOrder: time.optional(),
  neverSettle: z.boolean().optional(),
  // Identifies the automatic batch until the task is moved manually or reopened.
  settledBy: id.optional(),
  settledAt: time.optional(),
  // Only undo_put_back may reopen a peer settled by a put-back.
  settledByPutBack: id.optional(),
  wakeAt: time.optional(),
  wakeOnQuota: z.boolean().default(false),
  // What most recently moved the task out of "snoozed". Cleared by set_box.
  wakeReason: z
    .enum([
      "time",
      "quota",
      "awaiting_approval",
      "awaiting_answer",
      "login_required",
      "failed",
      "new_turn",
    ])
    .optional(),
  // The user asked for this one task to continue by itself when its quota resets.
  autoResume: z.boolean().default(false),
  quotaNotice: z.enum(["due", "unknown", "insufficient"]).optional(),
  quotaRetry: z.object({ attempt: z.int().min(1).max(3), at: time.optional() }).optional(),
  groupId: id.optional(),
  folderMissing: z.boolean().default(false),
  commands: z.array(AgentCommand).default([]),
  // The task ahead of this one in the same folder, set only while queued.
  waitingFor: id.optional(),
  // session/prompt has returned. The command might still be starting up.
  commandPromptReady: z.boolean().optional(),
  waitingForCommand: z.boolean().optional(),
  backgroundResume: z.boolean().optional(),
  backgroundCommands: z
    .array(
      z.object({
        turnId: id,
        toolCallId: id,
        title: z.string(),
        ...ToolDetails.shape.backgroundCommand.unwrap().shape,
      }),
    )
    .optional(),
  // Short facts for lists, kept by the engine so a list never has to load conversations.
  progress: z.object({ current: time, total: time, label: z.string() }).optional(),
  pending: z.string().optional(),
  // Set while the request in "pending" does not say what it will do. The UI words it.
  pendingUnclear: z.enum(["command", "action"]).optional(),
  // True only while the snapshot before a turn is being taken.
  backingUp: z.boolean().optional(),
  // The agent has finished. The folder stays busy while recording changes.
  recording: z.boolean().optional(),
  // Published before launching the agent, also on subsequent skipped turns.
  backupSkipped: BackupSkipped.optional(),
  summary: z.object({ files: time, additions: time, deletions: time }).optional(),
  startedAt: time.optional(),
  endedAt: time.optional(),
  // A finished plan waits for the user: the "plan" entry to show. Counts as waiting for them.
  planReady: id.optional(),
  goal: Goal.optional(),
  workspace: Workspace.default({ kind: "folder" }),
  // A side question about another task. Kept out of every list and count.
  sideOf: id.optional(),
  delegate: ChildLink.optional(),
  nativeHelpers: z.array(NativeHelper).optional(),
  secret: SecretRequest.optional(),
  // The same words given to several AIs at once.
  batchId: id.optional(),
  flowRunId: z.uuid().optional(),
  // Started by a schedule.
  scheduleId: id.optional(),
  forkedFrom: id.optional(),
  peerJobs: z
    .array(
      z.object({
        hostId: z.uuid(),
        deviceId: z.uuid(),
        commandId: z.uuid(),
        taskId: id,
        turnId: id,
      }),
    )
    .optional(),
  moveProposal: z.object({ hostId: z.uuid(), deviceId: z.uuid(), name: id, turnId: id }).optional(),
  transfer: Transfer.optional(),
  peerDevice: z.uuid().optional(),
  // The last turn had nothing worth telling. No notification and no unread mark.
  nothingToReport: z.boolean().optional(),
});
export type Task = z.infer<typeof Task>;
export const Conversation = z.object({
  task: Task,
  turns: z.array(Turn),
  entries: z.array(Entry),
  queue: z.array(QueuedMessage).default([]),
  page: z
    .object({
      older: z.boolean(),
      newer: z.boolean(),
      target: id.optional(),
      firstPrompt: z.string().optional(),
      pinned: z.array(Entry).optional(),
    })
    .optional(),
});
export type Conversation = z.infer<typeof Conversation>;

// always: the user wants to hear about it. if_needed: only when something is worth telling.
export const Report = z.enum(["always", "if_needed"]);
export type Report = z.infer<typeof Report>;
const command = { commandId: id };
const taskCommand = { ...command, taskId: id };
const sidebarCommand = { ...taskCommand, expectedRevision: time.optional() };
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
    suggest: z.boolean().optional(),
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
    mode: TurnMode.optional(),
    goal: z.strictObject({ text, maxRounds: z.int().min(1).max(50).optional() }).optional(),
    // Absent means the folder itself. `base` is a Git branch, only for folders with Git.
    copy: z
      .strictObject({
        base: id.optional(),
        branchStem: id.max(128).optional(),
        baseCommit: z
          .string()
          .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
          .optional(),
        repositories: RepositorySet.optional(),
        fromTaskId: id.optional(),
        setupPlanId: z.uuid().optional(),
        draftId: z.uuid().optional(),
      })
      .refine(
        ({ fromTaskId, base, baseCommit, setupPlanId, draftId, branchStem }) =>
          (!branchStem || (!fromTaskId && !draftId)) &&
          (!baseCommit || !!base) &&
          (fromTaskId ? !base && !setupPlanId && !draftId : !base || !draftId),
        "invalid_copy",
      )
      .optional(),
    batchId: id.optional(),
    scheduleId: id.optional(),
    flowRunId: z.uuid().optional(),
    report: Report.optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("continue"),
    text: text.optional(),
    sessionDecision: z
      .strictObject({ turnId: id, action: z.enum(["reuse", "handoff"]) })
      .optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("send"),
    scheduled: ScheduledDelivery.optional(),
    suggest: z.boolean().optional(),
    attachments,
    settings: Settings.optional(),
    text,
    mode: TurnMode.optional(),
    report: Report.optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("steer"), attachments, text }),
  z.strictObject({ ...taskCommand, type: z.literal("stop") }),
  z.strictObject({ ...taskCommand, type: z.literal("detach_commands"), turnId: id }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("stop_command"),
    turnId: id,
    toolCallId: id,
    asyncTaskId: id,
  }),
  // Only during this task's initial backup. Never skips recording after the agent stops.
  z.strictObject({ ...taskCommand, type: z.literal("skip_backup") }),
  z.strictObject({ ...taskCommand, type: z.literal("approve"), requestId: id, optionId: id }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("answer"),
    requestId: id,
    answer: Answer.nullable(),
    attachments,
  }),
  z.strictObject({ ...taskCommand, type: z.literal("fork"), cursorId: id, newTaskId: id, text }),
  // Another task with this conversation up to and including `entryId`, or all of it. Nothing
  // runs until the user writes the next message there.
  z.strictObject({
    ...taskCommand,
    type: z.literal("branch"),
    sideProject: id.optional(),
    completedOnly: z.boolean().optional(),
    newTaskId: id,
    entryId: id.optional(),
    copy: z
      .strictObject({
        base: id.optional(),
        baseCommit: z
          .string()
          .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
          .optional(),
      })
      .refine((v) => !v.baseCommit || !!v.base)
      .optional(),
  }),
  // The first question about `taskId`. Later ones are plain `send` to `newTaskId`.
  // Runs beside the task, reads only, takes no snapshot and never waits for the folder.
  z.strictObject({
    ...taskCommand,
    type: z.literal("ask_side"),
    modelId: id.optional(),
    newTaskId: id,
    text,
    // The part of an answer the user selected.
    quote: z.string().max(4000).optional(),
  }),
  // Do what the waiting plan says. With `newTaskId` a new task does it and this one stays.
  z.strictObject({
    ...taskCommand,
    type: z.literal("accept_plan"),
    entryId: id,
    newTaskId: id.optional(),
    permission: PermissionMode.optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("dismiss_plan"), entryId: id }),
  // null takes the goal away. Setting one on an idle task starts the first round.
  z.strictObject({
    ...taskCommand,
    type: z.literal("set_goal"),
    goal: z.strictObject({ text, maxRounds: z.int().min(1).max(50).optional() }).nullable(),
  }),
  // Pausing lets the current round finish. Resuming after "limit" or "stuck" allows maxRounds more.
  z.strictObject({ ...taskCommand, type: z.literal("pause_goal"), paused: z.boolean() }),
  // Bring what this copy changed into the original folder. Files the user changed there since
  // are conflicts: use them in `overwrite` with a NEW commandId, or leave them out with `paths`.
  z.strictObject({
    ...taskCommand,
    type: z.literal("put_back"),
    repository: id.optional(),
    pick: z.strictObject({ batchId: id, peers: z.array(PickPeer).min(1) }).optional(),
    paths: z.array(id).min(1).optional(),
    overwrite: z.array(id).optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("undo_put_back"),
    repository: id.optional(),
    putBackId: id.optional(),
    overwrite: z.array(id).optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("restore_copy"),
    version: id,
    fresh: z.boolean().optional(),
  }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("attach_repo"),
    projectDir: id,
    base: id.optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("clean_copy_cache"), version: id }),
  z.strictObject({
    ...command,
    type: z.literal("prepare_copy"),
    projectDir: id,
    draftId: z.uuid().optional(),
  }),
  z.strictObject({ ...command, type: z.literal("cancel_prepare_copy"), draftId: z.uuid() }),
  // Fails with "unsaved_copy" while it holds changes that were not put back, unless `force`.
  z.strictObject({
    ...taskCommand,
    type: z.literal("remove_copy"),
    force: z.boolean().optional(),
    cleanup: z.boolean().optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("set_config"), settings: Settings }),
  z.strictObject({ ...sidebarCommand, type: z.literal("rename"), title: text }),
  z.strictObject({
    ...sidebarCommand,
    type: z.literal("pin"),
    pinned: z.boolean(),
    pinnedAt: time.optional(),
  }),
  z.strictObject({ ...sidebarCommand, type: z.literal("mark_read"), unread: z.boolean() }),
  z.strictObject({ ...taskCommand, type: z.literal("delete") }),
  z.strictObject({
    ...taskCommand,
    type: z.literal("enqueue"),
    scheduled: ScheduledDelivery.optional(),
    queueId: id,
    text,
    attachments,
    when: z.enum(["next_step", "next_turn", "now", "interrupt"]),
    targetTurnId: id.optional(),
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
  z.strictObject({
    ...taskCommand,
    type: z.literal("clear_context"),
    disconnect: z.boolean().optional(),
  }),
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
    ...sidebarCommand,
    type: z.literal("set_box"),
    box: TaskBox,
    presetId: id.optional(),
    wakeAt: time.optional(),
    wakeOnQuota: z.boolean().optional(),
  }),
  z.strictObject({ ...taskCommand, type: z.literal("set_auto_resume"), enabled: z.boolean() }),
  z.strictObject({ ...sidebarCommand, type: z.literal("set_group"), groupId: id.nullable() }),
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
    repositories: RepositorySet.nullable().optional(),
    projectDir: id,
    displayName: text.max(150).nullable().optional(),
    expectedVersion: id.optional(),
    pinned: z.boolean().optional(),
    actions: z.array(ProjectAction.refine(canSaveAction)).max(50).optional(),
  }),
  z.strictObject({ ...command, type: z.literal("untrust"), projectDir: id }),
  z.strictObject({ ...command, type: z.literal("cleanup") }),
  // Use the conflicts from the previous receipt and a NEW commandId to confirm.
  z.strictObject({
    ...taskCommand,
    type: z.literal("undo"),
    stopCommands: z.literal(true).optional(),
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
  ContextQuery,
  z.strictObject({ type: z.literal("reply"), taskId: id, entryId: id }),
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
  // Days and hours are this computer's. `to` is not included.
  z.strictObject({
    type: z.literal("usage"),
    filter: UsageFilter.optional(),
    from: time,
    to: time,
    bucket: z.enum(["hour", "day"]),
  }),
  // What put_back would do now, in the original folder.
  z.strictObject({ type: z.literal("restore_copy_preview"), taskId: id }),
  z.strictObject({ type: z.literal("project_advice"), projectDir: id }),
  z.strictObject({ type: z.literal("put_back_preview"), taskId: id, repository: id.optional() }),
  z.strictObject({ type: z.literal("copies") }),
  // Whether a folder can be copied, and the Git branches a copy can start from.
  z.strictObject({
    type: z.literal("project_repos"),
    projectDir: id,
    details: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("copy_options"), projectDir: id }),
  z.strictObject({
    type: z.literal("conversation"),
    taskId: id,
    page: z
      .strictObject({
        limit: z.int().min(1).max(200),
        byteLimit: z
          .int()
          .min(1024)
          .max(4 * 1024 * 1024)
          .optional(),
        cursor: id.optional(),
        direction: z.enum(["before", "after", "around", "previous", "next", "last"]).optional(),
      })
      .optional(),
  }),
  z.strictObject({
    type: z.literal("output"),
    ...identity,
    toolCallId: id,
    revision: time.optional(),
  }),
  z.strictObject({ type: z.literal("find"), taskId: id, text: id }),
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
export const Request = z.union([Command, Query, DraftExchange]);
export type Request = z.infer<typeof Request>;
// Keep the browser fixture's command set separate from native-only workflows.
const anchor = z.strictObject({ id, side: z.enum(["before", "after"]) }).optional();
export const WorkflowCommand = z.discriminatedUnion("type", [
  // Continue the conversation in a different trusted folder. History and undo
  // stay with the archived original, whose latest turn must still match.
  z.strictObject({
    ...taskCommand,
    type: z.literal("move_task"),
    turnId: id,
    newTaskId: id,
    projectDir: id,
  }),
  z.strictObject({ ...command, type: z.literal("move_group"), groupId: id, anchor }),
  z.strictObject({
    ...command,
    type: z.literal("move_tasks"),
    taskIds: z
      .array(id)
      .min(1)
      .max(1000)
      .refine((ids) => new Set(ids).size === ids.length),
    groupId: id.nullable(),
    anchor,
  }),
  z.strictObject({ ...sidebarCommand, type: z.literal("set_auto_settle"), enabled: z.boolean() }),
  z.strictObject({ ...command, type: z.literal("confirm_settlement"), previewId: id }),
  z.strictObject({ ...command, type: z.literal("undo_settlement"), batchId: id }),
]);
export const WorkflowQuery = z.discriminatedUnion("type", [
  // An omitted days value uses keepStepsDays, including 0 (disabled). Cancel
  // with the same requestId when the dialog closes or its selection changes.
  z.strictObject({
    type: z.literal("step_estimate"),
    requestId: id,
    days: z.union([z.literal(30), z.literal(90)]).optional(),
  }),
  z.strictObject({ type: z.literal("cancel_step_estimate"), requestId: id }),
  z.strictObject({
    type: z.literal("prompt_history"),
    taskId: id.optional(),
    beforeEntryId: id.optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  z.strictObject({
    type: z.literal("suggest_prompt"),
    ...identity,
    revision: time,
    empty: z.boolean(),
    dismiss: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("generate_text"),
    requestId: id,
    purpose: TextPurpose.exclude(["suggestion"]),
    translateToEnglish: z.boolean().optional(),
    // Desktop requires a trusted project for the relative names in paths.
    projectDir: id.optional(),
    input: text,
    paths: z.array(id).max(1000).optional(),
  }),
  z.strictObject({ type: z.literal("snooze_times") }),
  z.strictObject({ type: z.literal("settlement_preview"), days: z.int().min(1).max(3650) }),
  z.strictObject({ type: z.literal("settlement_batches") }),
]);
export const EngineCommand = z.union([Command, WorkflowCommand]);
export type EngineCommand = z.infer<typeof EngineCommand>;
export const EngineQuery = z.union([Query, WorkflowQuery]);
export type EngineQuery = z.infer<typeof EngineQuery>;
export const EngineRequest = z.union([EngineCommand, EngineQuery, DraftExchange]);
export type EngineRequest = z.infer<typeof EngineRequest>;
export const Receipt = z.object({
  turnId: id.optional(),
  type: z.literal("receipt"),
  commandId: id,
  status: z.enum(["accepted", "done", "conflict", "failed", "interrupted"]),
  conflicts: z.array(id).optional(),
  results: z.array(z.object({ taskId: id, error: id.optional() })).optional(),
  settlementId: id.optional(),
  affected: z.array(id).optional(),
  error: z.string().optional(),
  putBack: PutBackRecord.optional(),
  taskId: id.optional(),
});
export type Receipt = z.infer<typeof Receipt>;
const tokens = {
  input: time,
  // Part of `input` that was read from the vendor's cache.
  cached: time,
  output: time,
};
// Money is US dollars at the vendor's public API price, worked out here and never a bill.
// It is absent when a model has no known price. Token counts are what the adapter reported.
export const UsageAmount = z.object({
  ...tokens,
  cost: z.number().nonnegative().optional(),
  // A peer may report totals without a complete input/output/cache breakdown.
  // In that case the three fields above only sum the reported components.
  totalTokens: time.optional(),
  incomplete: z.boolean().optional(),
});
export type UsageAmount = z.infer<typeof UsageAmount>;
export const SmallUsage = z.object({
  purpose: TextPurpose,
  agentId: id,
  modelId: id,
  calls: time,
  totalTokens: time,
  unknownCalls: time,
  costUsd: z.number().nonnegative().optional(),
});
export type SmallUsage = z.infer<typeof SmallUsage>;
export const UsageReport = z.object({
  // Separate from coding task totals. Unknown counts are not free calls.
  smallJobs: z.array(SmallUsage).optional(),
  total: UsageAmount,
  // What the cached part would have cost extra at the full input price.
  cacheSaved: z.number().nonnegative().optional(),
  completedTasks: time,
  buckets: z.array(
    z.object({
      at: time,
      agents: z.array(z.object({ agentId: id, amount: UsageAmount })),
      unknownTurns: time.optional(),
    }),
  ),
  models: z.array(
    z.object({
      agentId: id,
      modelId: id.optional(),
      name: z.string().optional(),
      amount: UsageAmount,
    }),
  ),
  // Some of the usage above has no price, so the money is lower than it should be.
  unpriced: z.boolean(),
  // Some rates use the base price because speed or call lengths were missing.
  estimated: z.boolean().optional(),
  // Turns that reported no token counts at all.
  unknownTurns: time,
  prices: z.object({
    asOf: z.iso.date(),
    cnyPerUsd: z.number().positive(),
    exchangeDate: z.iso.date().optional(),
  }),
  // Usage is kept from this moment on. Nothing earlier can be shown.
  since: time.optional(),
});
export type UsageReport = z.infer<typeof UsageReport>;
export const PutBackFile = z.object({
  change: Change,
  // The original folder's file is no longer what the copy started from.
  conflict: z.boolean(),
  // The original already has exactly this content.
  same: z.boolean(),
});
export type PutBackFile = z.infer<typeof PutBackFile>;
export const CopyInfo = z.object({
  taskId: id,
  projectDir: id,
  workDir: id,
  method: z.enum(["worktree", "files"]),
  bytes: time.optional(),
  lastUsedAt: time,
  unsaved: z.boolean(),
  status: z.enum(["unchanged", "returned", "unsaved", "unknown"]).optional(),
  keep: z.enum(["shared", "busy", "protected", "offline", "preparing", "interrupted"]).optional(),
  cache: CachePreview.optional(),
  settledAt: time.optional(),
});
export type CopyInfo = z.infer<typeof CopyInfo>;
const agent = { status: AgentStatus, quota: Quota };
const project = {
  repositories: RepositorySet.optional(),
  projectDir: id,
  displayName: text.max(150).optional(),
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
  ContextInfo,
  z.object({ type: z.literal("reply"), text: z.string() }),
  Receipt,
  DraftResult,
  z.object({
    type: z.literal("output"),
    revision: time,
    tail: z.string().optional(),
    truncated: z.boolean().optional(),
  }),
  z.object({ type: z.literal("find"), matches: z.array(z.object({ entryId: id, count: time })) }),
  z.object({
    type: z.literal("step_estimate"),
    requestId: id,
    days: z.union([z.literal(0), z.literal(30), z.literal(90)]),
    // Count unique tool steps, not versions of the same step in the event log.
    count: time,
    bytes: time,
    oldestAt: time.optional(),
    cancelled: z.boolean(),
  }),
  z.object({ type: z.literal("cancel_step_estimate"), requestId: id, cancelled: z.boolean() }),
  z.object({
    type: z.literal("prompt_history"),
    items: z.array(
      z.object({
        taskId: id,
        entryId: id,
        at: time,
        text: z.string(),
        attachments: z.array(Attachment),
        unavailable: time,
      }),
    ),
    nextBeforeEntryId: id.optional(),
  }),
  z.object({
    type: z.literal("suggest_prompt"),
    ...identity,
    revision: time,
    text: z.string().optional(),
    source: z.enum(["native", "model"]).optional(),
    extraUsage: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("generate_text"),
    requestId: id,
    text: z.string(),
    source: z.enum(["local", "model"]),
    reason: TextIssue.optional(),
  }),
  z.object({
    type: z.literal("snooze_times"),
    times: z.array(z.object({ presetId: id, label: text, wakeAt: time })),
  }),
  z.object({
    type: z.literal("settlement_preview"),
    previewId: id,
    days: time,
    candidates: z.array(
      z.object({
        taskId: id,
        title: z.string(),
        lastActivityAt: time,
        reason: z.literal("idle_completed"),
      }),
    ),
  }),
  z.object({
    type: z.literal("settlement_batches"),
    confirmedDays: time,
    batches: z.array(z.object({ batchId: id, at: time, taskIds: z.array(id) })),
  }),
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
  z.object({ type: z.literal("usage"), ...UsageReport.shape }),
  z.object({
    type: z.literal("put_back_preview"),
    files: z.array(PutBackFile),
    skipped: z.array(Skip),
  }),
  z.object({ type: z.literal("restore_copy_preview"), ...CopyRestore.shape }),
  z.object({ type: z.literal("project_advice"), advice: ProjectAdvice.optional() }),
  z.object({ type: z.literal("copies"), copies: z.array(CopyInfo) }),
  z.object({
    type: z.literal("project_repos"),
    repositories: z.array(ProjectRepository),
    suggestions: z.array(id),
    selection: RepositorySet.optional(),
  }),
  z.object({
    type: z.literal("copy_options"),
    available: z.boolean(),
    reason: z.enum(["too_large", "no_space", "unsupported"]).optional(),
    git: z.boolean(),
    current: z.string().optional(),
    branches: z.array(id),
  }),
]);
export type Response = z.infer<typeof Response>;
export interface EnginePort {
  request(message: Request): Promise<Response>;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}
export interface NativeEnginePort extends EnginePort {
  request(message: EngineRequest): Promise<Response>;
}
