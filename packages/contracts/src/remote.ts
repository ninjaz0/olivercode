import { z } from "zod";
import {
  type HomeFrame,
  type HomeKeys,
  homeSecret,
  homeSignature,
  homeTransport,
  remoteUUID,
} from "./home.ts";
import { PermissionMode } from "./permission.ts";
import { Visual } from "./render.ts";
import { done, id, none, type ServiceDef, text, time } from "./service.ts";
import { TransferAction, TransferReply } from "./transfer.ts";

export * from "./home.ts";

export const REMOTE_PROTOCOL = 1;
export const REMOTE_PATH = "/api/remote";
export const REMOTE_PORT = 47831;
export const PAIR_LIFETIME = 5 * 60_000;
export const RemotePermission = z.enum([
  "progress",
  "details",
  "respond",
  "compose",
  "terminal",
  "transfer",
  "download",
  "preferences",
]);
export type RemotePermission = z.infer<typeof RemotePermission>;
export const remoteDefaults: readonly RemotePermission[] = ["progress", "details"];
export const remoteFeatures = [
  "tasks",
  "search",
  "capacity",
  "transfer",
  "download",
  "preferences",
  "conversation",
  "changes",
  "answer",
  "approve",
  "send",
  "create",
  "terminal",
  "receipt",
  "projects",
  "stop",
  "set_box",
  "move",
  "upload",
  "files",
  "file",
  "preview",
  "notice",
  "presence",
  "subscription",
  "queue",
  "usage",
  "reviews",
];
const permissions = z.array(RemotePermission).max(RemotePermission.options.length);
const name = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const kind = z.enum(["phone", "computer"]);
const device = { deviceId: z.uuid(), name, kind };
export const RemoteGrant = z.strictObject({
  ...device,
  permissions,
  ceiling: PermissionMode.optional(),
  revision: time,
  taskIds: z.array(id).optional(),
  screens: z.array(id).optional(),
  pairedAt: time,
  lastUsed: time,
});
export type RemoteGrant = z.infer<typeof RemoteGrant>;
export const PairRequest = z.strictObject({
  requestId: z.uuid(),
  name,
  kind,
  digits: z.string().regex(/^\d{4}$/),
  expiresAt: time,
});
export type PairRequest = z.infer<typeof PairRequest>;

const features = z.array(id.max(64)).max(64);
const profile = { protocol: z.int(), version: id.max(64), features };
export const RemoteHello = z.strictObject({ type: z.literal("hello"), ...profile });
export type RemoteHello = z.infer<typeof RemoteHello>;
const code = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const host = { hostId: z.uuid(), name, icon: z.enum(["desktop", "laptop", "server"]) };
export const RemoteWelcome = z.object({
  type: z.literal("welcome"),
  ...profile,
  ...host,
  now: time,
  challenge: code,
  maxBytes: time,
});
export type RemoteWelcome = z.infer<typeof RemoteWelcome>;
// Sign the exact payload string. Never re-serialize a parsed object to verify a signature.
export const RemoteWire = z.discriminatedUnion("type", [
  RemoteHello,
  z.strictObject({
    type: z.literal("call"),
    hostId: z.uuid(),
    challenge: code,
    publicKey: id.max(160),
    signature: id.max(128),
    payload: id,
  }),
]);
export type RemoteWire = z.infer<typeof RemoteWire>;
export const RemoteCursor = z.strictObject({
  hostId: z.uuid(),
  taskId: id.optional(),
  mark: id.max(128),
});
export type RemoteCursor = z.infer<typeof RemoteCursor>;
const task = { taskId: id };
const sync = { cursor: RemoteCursor.optional(), waitMs: z.int().min(0).max(25_000).optional() };
const write = { ...task, turnId: id, commandId: z.uuid() };
export const remoteImageTypes = z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const remoteImageLimit = 10 * 1024 * 1024;
export const remoteImageCount = 8;
export const remoteChunk = 384 * 1024;
const images = z.array(z.uuid()).max(remoteImageCount).optional();
export const RemoteProject = z.object({
  projectId: id,
  name: id,
  agents: z.array(z.object({ agentId: id, name: id, auto: z.boolean() })),
});
export type RemoteProject = z.infer<typeof RemoteProject>;
export const RemoteSubscription = z.strictObject({
  endpoint: id.max(4096),
  auth: id.max(64),
  p256dh: id.max(128),
});
export type RemoteSubscription = z.infer<typeof RemoteSubscription>;
export const RemoteRobot = z.enum(["feishu", "dingtalk", "wecom", "custom"]);
export type RemoteRobot = z.infer<typeof RemoteRobot>;
const answer = z
  .record(id, z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
  .nullable();
const theme = z.enum(["system", "dark", "light"]);
export const RemoteCall = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("download"),
    ...task,
    path: id,
    offset: time,
    stream: z.uuid().optional(),
  }),
  z.strictObject({
    type: z.literal("preferences"),
    change: z.strictObject({ expected: theme, theme }).optional(),
  }),
  z.strictObject({ type: z.literal("transfer"), step: TransferAction }),
  z.strictObject({ type: z.literal("pair"), code, name, kind }),
  z.strictObject({ type: z.literal("session") }),
  z.strictObject({ type: z.literal("tasks"), ...sync }),
  z.strictObject({ type: z.literal("search"), text }),
  z.strictObject({ type: z.literal("conversation"), ...task, ...sync, before: id.optional() }),
  z.strictObject({ type: z.literal("changes"), ...task }),
  z.strictObject({ type: z.literal("diff"), ...task, path: id }),
  z.strictObject({ type: z.literal("terminal"), ...task }),
  z.strictObject({ type: z.literal("approve"), ...write, requestId: id, optionId: id }),
  z.strictObject({ type: z.literal("answer"), ...write, requestId: id, answer }),
  z.strictObject({ type: z.literal("stop"), ...write }),
  z.strictObject({
    type: z.literal("set_box"),
    ...write,
    box: z.enum(["active", "snoozed", "settled"]),
    wakeAt: time.optional(),
    expectedRevision: time.optional(),
  }),
  z.strictObject({
    type: z.literal("move"),
    ...write,
    anchor: id,
    side: z.enum(["before", "after"]),
  }),
  z.strictObject({ type: z.literal("projects") }),
  z.strictObject({ type: z.literal("capacity"), projectId: id, agentId: id }),
  z.strictObject({ type: z.literal("usage") }),
  z.strictObject({ type: z.literal("files"), ...task, path: z.string() }),
  z.strictObject({ type: z.literal("file"), ...task, path: id }),
  z.strictObject({ type: z.literal("preview"), ...task }),
  z.strictObject({ type: z.literal("notice"), locator: z.uuid().optional() }),
  z.strictObject({ type: z.literal("presence"), taskId: id.nullable() }),
  z.strictObject({
    type: z.literal("subscription"),
    commandId: z.uuid(),
    subscription: RemoteSubscription.nullable(),
  }),
  z.strictObject({
    type: z.literal("upload"),
    imageId: z.uuid(),
    mimeType: remoteImageTypes,
    size: z.int().positive().max(remoteImageLimit),
    offset: time,
    data: z
      .base64()
      .max((remoteChunk / 3) * 4)
      .optional(),
  }),
  z.strictObject({
    type: z.literal("send"),
    ...write,
    text,
    images,
    when: z.enum(["next_turn", "steer"]).optional(),
    expectedPermission: PermissionMode.optional(),
  }),
  z
    .strictObject({
      type: z.literal("create"),
      commandId: z.uuid(),
      taskId: id.optional(),
      turnId: id.optional(),
      text,
      images,
      projectId: id.optional(),
      agentId: id.optional(),
      permission: PermissionMode.optional(),
      match: id.optional(),
      copy: z.boolean().optional(),
    })
    .refine(
      (c) =>
        !!c.taskId === !!c.turnId && !!c.projectId === !!c.agentId && (!!c.taskId || !!c.projectId),
    ),
  z.strictObject({ type: z.literal("receipt"), commandId: z.uuid() }),
  z.strictObject({ type: z.literal("logout"), commandId: z.uuid() }),
]);
export type RemoteCall = z.infer<typeof RemoteCall>;
export const RemoteError = z.enum([
  "invalid",
  "too_large",
  "slow_down",
  "upgrade_host",
  "upgrade_client",
  "wrong_host",
  "challenge_expired",
  "invalid_proof",
  "pair_expired",
  "pair_used",
  "pending",
  "denied",
  "unpaired",
  "forbidden",
  "unsupported",
  "stale",
  "command_id_reused",
  "unavailable",
  "desktop_only",
]);
export type RemoteError = z.infer<typeof RemoteError>;
export const RemoteTask = z.object({
  ...task,
  title: z.string(),
  state: id,
  turnId: id,
  updatedAt: time,
  agentId: id,
  projectId: id.optional(),
  projectName: id.optional(),
  source: z.object({ hostId: id, name: id }).optional(),
  permission: PermissionMode.optional(),
  box: z.enum(["active", "snoozed", "settled", "archived"]).optional(),
  sidebarRevision: time.optional(),
  manualOrder: time.optional(),
  groupId: id.optional(),
  groupName: id.optional(),
  pending: z.string().optional(),
  planReady: z.boolean().optional(),
  desktopOnly: z.boolean().optional(),
  reviewUrl: id.optional(),
  reviews: z
    .array(
      z.object({
        repo: id,
        number: z.int().positive(),
        title: z.string().optional(),
        state: z.enum(["open", "closed", "merged"]),
        checks: z.enum(["passed", "running", "failed", "none", "unknown", "approval"]),
      }),
    )
    .optional(),
  summary: z.object({ files: time, additions: time, deletions: time }).optional(),
  progress: z.object({ current: time, total: time, label: z.string() }).optional(),
});
export type RemoteTask = z.infer<typeof RemoteTask>;
const card = { requestId: id, status: z.enum(["pending", "answered", "cancelled"]) };
const entry = { entryId: id, turnId: id, at: time };
export const RemoteEntry = z.discriminatedUnion("kind", [
  z.object({
    ...entry,
    kind: z.literal("message"),
    role: z.enum(["user", "assistant", "steering"]),
    text: z.string(),
    messageId: id.optional(),
    visual: Visual.optional(),
    pictures: z.array(z.object({ id, mimeType: remoteImageTypes, data: id })).optional(),
    missingPictures: z.boolean().optional(),
  }),
  z.object({ ...entry, kind: z.literal("tool"), title: z.string(), status: id }),
  z.object({ ...entry, kind: z.literal("plan"), text: z.string() }),
  z.object({
    ...entry,
    kind: z.literal("approval"),
    ...card,
    title: z.string(),
    toolKind: id.optional(),
    command: z.string().optional(),
    paths: z.array(id),
    diffs: z.array(z.object({ path: id, oldText: z.string().nullish(), newText: z.string() })),
    rawInput: z.string().optional(),
    detailsMissing: z.boolean(),
    options: z.array(
      z.object({ optionId: id, name: z.string(), kind: z.enum(["allow_once", "reject_once"]) }),
    ),
    selected: id.optional(),
  }),
  z.object({
    ...entry,
    kind: z.literal("question"),
    ...card,
    message: z.string(),
    schema: z.record(z.string(), z.json()),
    answer: answer.optional(),
  }),
]);
export type RemoteEntry = z.infer<typeof RemoteEntry>;
const change = z.object({
  path: id,
  kind: z.enum(["added", "modified", "deleted", "renamed"]),
  oldPath: id.optional(),
  binary: z.boolean(),
  additions: time.optional(),
  deletions: time.optional(),
});
export const RemoteReceipt = z.object({
  type: z.literal("receipt"),
  commandId: z.uuid(),
  status: z.enum(["unknown", "accepted", "done", "failed", "interrupted", "conflict"]),
  taskId: id.optional(),
  turnId: id.optional(),
  error: RemoteError.optional(),
  received: z.boolean().optional(),
});
export type RemoteReceipt = z.infer<typeof RemoteReceipt>;
export const RemoteReply = z.discriminatedUnion("type", [
  TransferReply,
  z.object({ type: z.literal("preferences"), theme }),
  z.object({
    type: z.literal("download"),
    size: time,
    hash: id,
    stream: z.uuid(),
    data: z.base64(),
  }),
  RemoteWelcome,
  z.object({
    type: z.literal("capacity"),
    version: id,
    load: time,
    issue: z.enum(["busy", "login", "quota", "project", "memory"]).optional(),
  }),
  z.object({ type: z.literal("search"), taskIds: z.array(id) }),
  z.object({ type: z.literal("projects"), projects: z.array(RemoteProject) }),
  z.object({
    type: z.literal("usage"),
    meters: z.array(
      z.object({
        agentId: id,
        id,
        label: z.string(),
        usedPercent: z.number(),
        resetsAt: z.string().optional(),
      }),
    ),
  }),
  z.object({ type: z.literal("upload"), offset: time }),
  z.object({
    type: z.literal("files"),
    items: z.array(z.object({ name: id, path: id, kind: z.enum(["file", "dir"]) })),
    truncated: z.boolean(),
  }),
  z.object({
    type: z.literal("file"),
    text: z.string().optional(),
    truncated: z.boolean().optional(),
    picture: z.object({ mimeType: remoteImageTypes, data: id }).optional(),
  }),
  z.object({ type: z.literal("preview"), data: id }),
  z.object({
    type: z.literal("notice"),
    publicKey: id,
    enabled: z.boolean(),
    taskId: id.optional(),
  }),
  z.object({ type: z.literal("presence") }),
  z.object({ type: z.literal("error"), code: RemoteError }),
  z.object({ type: z.literal("pair"), request: PairRequest }),
  z.object({ type: z.literal("session"), grant: RemoteGrant }),
  z.object({ type: z.literal("unchanged"), cursor: RemoteCursor }),
  z.object({ type: z.literal("tasks"), cursor: RemoteCursor, tasks: z.array(RemoteTask) }),
  z.object({
    type: z.literal("conversation"),
    cursor: RemoteCursor,
    task: RemoteTask,
    entries: z.array(RemoteEntry),
    older: z.boolean(),
    nextBefore: id.optional(),
  }),
  z.object({ type: z.literal("changes"), changes: z.array(change) }),
  z.object({
    type: z.literal("diff"),
    change,
    before: z.string().optional(),
    after: z.string().optional(),
  }),
  z.object({
    type: z.literal("terminal"),
    terminals: z.array(z.object({ title: z.string(), data: z.string(), running: z.boolean() })),
  }),
  RemoteReceipt,
]);
export type RemoteReply = z.infer<typeof RemoteReply>;

// Only on the local desktop bridge. There is no wire operation that accepts a service name.
const route = z.enum(["local", "lan", "tailscale"]);
const networkConfirmation = z.enum(["home", "public"]);
export const RemoteRoute = z.strictObject({
  mode: route,
  port: z.int().min(1024).max(65535),
  address: id.optional(),
  networkId: id.optional(),
  domain: id.optional(),
});
export type RemoteRoute = z.infer<typeof RemoteRoute>;
export const RemoteStatus = z.object({
  ...host,
  route: RemoteRoute.optional(),
  origin: id.optional(),
  problem: id.optional(),
  seenAt: time.optional(),
  pending: PairRequest.optional(),
  devices: z.array(RemoteGrant),
});
export type RemoteStatus = z.infer<typeof RemoteStatus>;
export const RemotePlan = z.object({
  planId: z.uuid(),
  origin: id,
  commands: z.array(id),
  existing: z.array(id),
  confirmation: networkConfirmation.optional(),
  blocked: id.optional(),
});
export type RemotePlan = z.infer<typeof RemotePlan>;
const grant = {
  screens: z.array(id).optional(),
  permissions,
  ceiling: PermissionMode.optional(),
  taskIds: z.array(id).optional(),
};
export const RemoteApi = {
  methods: {
    status: { input: none, output: RemoteStatus },
    robotStatus: {
      input: none,
      output: z.object({ kind: RemoteRobot.optional(), memory: z.boolean(), failed: z.boolean() }),
    },
    robot: {
      input: z.strictObject({
        config: z.strictObject({ kind: RemoteRobot, url: id.max(4096) }).nullable(),
      }),
      output: done,
    },
    rename: { input: z.strictObject({ name, icon: host.icon }), output: done },
    interfaces: {
      input: none,
      output: z.array(
        z.object({
          name: id,
          address: id,
          private: z.boolean(),
          public: z.boolean().optional(),
          networkId: id.optional(),
          trusted: z.boolean().optional(),
        }),
      ),
    },
    plan: { input: RemoteRoute, output: RemotePlan },
    enable: {
      input: z.strictObject({ planId: z.uuid(), confirmation: networkConfirmation.optional() }),
      output: done,
    },
    disable: { input: none, output: done },
    check: {
      input: none,
      output: z.object({ stage: id, ok: z.boolean(), traceId: z.uuid(), seenAt: time.optional() }),
    },
    invite: {
      input: none,
      output: z.object({ url: id, computerUrl: id.optional(), expiresAt: time }),
    },
    cancel: { input: none, output: done },
    decide: {
      input: z.strictObject({ requestId: z.uuid(), allow: z.boolean(), ...grant }),
      output: done,
    },
    narrow: {
      input: z.strictObject({ deviceId: z.uuid(), revision: time, ...grant }),
      output: done,
    },
    revoke: { input: z.strictObject({ deviceId: z.uuid() }), output: done },
  },
  events: z.strictObject({
    type: z.literal("changed"),
    stopped: z.enum(["network_changed", "tailscale_offline"]).optional(),
    pairing: z.literal(true).optional(),
  }),
} satisfies ServiceDef;

export function remoteProof(hostId: string, challenge: string, payload: string) {
  return new TextEncoder().encode(`OliverCode/1\n${hostId}\n${challenge}\n${payload}`);
}
export type RemoteKeys = CryptoKeyPair | HomeKeys;
export function remoteKey(): Promise<CryptoKeyPair>;
export function remoteKey(fingerprint: string): Promise<HomeKeys>;
export function remoteKey(fingerprint: string | undefined): Promise<RemoteKeys>;
export async function remoteKey(fingerprint?: string): Promise<RemoteKeys> {
  if (fingerprint !== undefined)
    return { fingerprint: code.parse(fingerprint), secretKey: homeSecret() };
  return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
}
function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
export type RemoteTransport = (message: RemoteWire | HomeFrame) => Promise<unknown>;
export function remoteClient(
  transport: RemoteTransport,
  keys: RemoteKeys,
  hostId: string,
  version = "1",
  supported = remoteFeatures,
) {
  const send =
    "fingerprint" in keys ? homeTransport(transport, hostId, keys.fingerprint) : transport;
  async function hello() {
    // Never downgrade to a signed but unencrypted request on a household HTTP origin.
    if (
      !("fingerprint" in keys) &&
      globalThis.location?.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
    )
      return { type: "error", code: "wrong_host" } as const;
    const reply = RemoteReply.parse(
      await send({ type: "hello", protocol: REMOTE_PROTOCOL, version, features: supported }),
    );
    if (reply.type === "error") return reply;
    if (reply.type !== "welcome" || reply.hostId !== hostId)
      return { type: "error", code: "wrong_host" } as const;
    if (reply.protocol !== REMOTE_PROTOCOL)
      return {
        type: "error",
        code: reply.protocol > REMOTE_PROTOCOL ? "upgrade_client" : "upgrade_host",
      } as const;
    return reply;
  }
  return {
    hello,
    async request(call: RemoteCall): Promise<RemoteReply> {
      const payload = JSON.stringify(RemoteCall.parse(call));
      const welcome = await hello();
      if (welcome.type === "error") return welcome;
      const { challenge } = welcome;
      const proof = remoteProof(hostId, challenge, payload);
      const credentials =
        "fingerprint" in keys
          ? homeSignature(keys.secretKey, proof)
          : {
              publicKey: encode(await crypto.subtle.exportKey("spki", keys.publicKey)),
              signature: encode(
                await crypto.subtle.sign(
                  { name: "ECDSA", hash: "SHA-256" },
                  keys.privateKey,
                  proof,
                ),
              ),
            };
      return RemoteReply.parse(
        await send({ type: "call", hostId, challenge, ...credentials, payload }),
      );
    },
  };
}

// In-process fixture for the phone and computer clients. No listener, persistent data or AI.
export function fakeRemoteHost(permissions: RemotePermission[] = [...remoteDefaults, "respond"]) {
  const hostId = remoteUUID();
  const pairCode = "x".repeat(43);
  const task: RemoteTask = {
    taskId: "sample",
    title: "整理本周进度",
    turnId: "turn",
    state: "awaiting_approval",
    agentId: "test",
    updatedAt: Date.now(),
  };
  const entries: RemoteEntry[] = [
    {
      kind: "approval",
      entryId: "one",
      turnId: "turn",
      at: Date.now(),
      requestId: "check",
      status: "pending",
      title: "读取本周进度",
      command: "git status",
      paths: [],
      diffs: [],
      detailsMissing: false,
      options: [
        { optionId: "yes", name: "允许一次", kind: "allow_once" },
        { optionId: "no", name: "拒绝", kind: "reject_once" },
      ],
    },
  ];
  const grant: RemoteGrant = {
    deviceId: remoteUUID(),
    name: "测试手机",
    kind: "phone",
    permissions,
    revision: 1,
    pairedAt: Date.now(),
    lastUsed: Date.now(),
  };
  const receipts = new Map<string, RemoteReceipt>();
  let pending = false;
  let paired = false;
  let key = "";
  let mark = "1";
  const send = async (input: RemoteWire | HomeFrame): Promise<RemoteReply> => {
    if (input.type === "open" || input.type === "sealed")
      return { type: "error", code: "unsupported" };
    if (input.type === "hello")
      return {
        type: "welcome",
        protocol: 1,
        version: "mock",
        hostId,
        name: "家里的电脑",
        icon: "desktop",
        features: [
          "tasks",
          "conversation",
          "approve",
          "answer",
          "send",
          "create",
          "changes",
          "receipt",
          "terminal",
        ].filter((f) => input.features.includes(f)),
        now: Date.now(),
        challenge: "a".repeat(43),
        maxBytes: 1048576,
      };
    const call = RemoteCall.parse(JSON.parse(input.payload));
    if (call.type === "pair" && call.code === pairCode && !key) {
      key = input.publicKey;
      pending = true;
      grant.name = call.name;
      grant.kind = call.kind;
      return {
        type: "pair",
        request: {
          requestId: remoteUUID(),
          name: call.name,
          kind: call.kind,
          digits: "4821",
          expiresAt: Date.now() + PAIR_LIFETIME,
        },
      };
    }
    if (!paired || key !== input.publicKey)
      return { type: "error", code: pending ? "pending" : "unpaired" };
    if (call.type === "session") return { type: "session", grant };
    if (call.type === "receipt")
      return (
        receipts.get(call.commandId) ?? {
          type: "receipt",
          commandId: call.commandId,
          status: "unknown",
        }
      );
    const need =
      call.type === "tasks"
        ? "progress"
        : call.type === "approve" || call.type === "answer"
          ? "respond"
          : call.type === "terminal"
            ? "terminal"
            : call.type === "send" || call.type === "create"
              ? "compose"
              : "details";
    if (call.type !== "logout" && !permissions.includes(need))
      return { type: "error", code: "forbidden" };
    const cursor = { hostId, mark, taskId: call.type === "conversation" ? call.taskId : undefined };
    if (
      "cursor" in call &&
      call.cursor?.mark === mark &&
      call.cursor.hostId === hostId &&
      call.cursor.taskId === cursor.taskId
    )
      return { type: "unchanged", cursor };
    if (call.type === "tasks") return { type: "tasks", tasks: [task], cursor };
    if (call.type === "conversation")
      return { type: "conversation", entries, task, cursor, older: false };
    const change = {
      path: "进度.md",
      kind: "modified",
      binary: false,
      additions: 1,
      deletions: 0,
    } as const;
    if (call.type === "changes") return { type: "changes", changes: [change] };
    if (call.type === "diff") return { type: "diff", change, before: "", after: "已整理" };
    if (call.type === "terminal") return { type: "terminal", terminals: [] };
    if (!("commandId" in call)) return { type: "error", code: "pair_used" };
    const prior = receipts.get(call.commandId);
    if (prior) return prior;
    if (call.type === "logout") paired = false;
    if (call.type === "approve" || call.type === "answer") {
      const card = entries.find((e) => "requestId" in e && e.requestId === call.requestId);
      if (!card || !("status" in card) || card.status !== "pending")
        return { type: "error", code: "stale" };
      card.status = "answered";
      task.state = "completed";
    }
    if ("text" in call)
      entries.push({
        kind: "message",
        role: "user",
        text: call.text,
        entryId: remoteUUID(),
        turnId: "turn",
        at: Date.now(),
      });
    mark = remoteUUID();
    const receipt: RemoteReceipt = {
      type: "receipt",
      status: "done",
      commandId: call.commandId,
      taskId: task.taskId,
    };
    receipts.set(call.commandId, receipt);
    return receipt;
  };
  return {
    hostId,
    pairCode,
    send,
    allow() {
      paired = pending;
      pending = false;
    },
    revoke() {
      paired = pending = false;
    },
    update(text: string) {
      mark = remoteUUID();
      entries.push({
        kind: "message",
        role: "assistant",
        entryId: mark,
        turnId: "turn",
        at: Date.now(),
        text,
      });
    },
  };
}
