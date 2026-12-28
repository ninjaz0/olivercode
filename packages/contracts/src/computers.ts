import { z } from "zod";
import { RemoteApi, RemoteCall, RemoteGrant, RemoteReply, RemoteTask } from "./remote.ts";
import { done, id, none, type ServiceDef, time } from "./service.ts";
import { MovePlan, MoveProgress, Transfer } from "./transfer.ts";

const host = { hostId: z.uuid() };
export const ComputerRoute = z.strictObject({ origin: id.max(512), ssh: id.max(128).optional() });
export type ComputerRoute = z.infer<typeof ComputerRoute>;
export const ComputerSettings = RemoteApi.methods.rename.input.extend({
  ...host,
  pinned: z.boolean(),
  identification: z.enum(["code", "kind"]).optional(),
  weight: z.enum(["high", "normal", "low", "manual"]).optional(),
  routes: z.array(ComputerRoute).min(1).max(12),
});
export type ComputerSettings = z.infer<typeof ComputerSettings>;
export const Computer = ComputerSettings.extend({
  status: z.enum([
    "pending",
    "online",
    "offline",
    "locked",
    "revoked",
    "denied",
    "wrong_host",
    "upgrade_host",
    "upgrade_client",
  ]),
  digits: id.optional(),
  reliability: z.number().min(0).max(1).optional(),
  lastSeen: time.optional(),
  traceId: z.uuid(),
  via: time.optional(),
  unconfirmed: z.array(z.uuid()).optional(),
  temporary: z.boolean(),
  grant: RemoteGrant.optional(),
  features: z.array(id),
  tasks: z.array(RemoteTask),
});
export type Computer = z.infer<typeof Computer>;
export const ComputerList = z.object({
  automatic: z.boolean().optional(),
  controller: z.boolean(),
  nextController: z.boolean(),
  computers: z.array(Computer),
});
export type ComputerList = z.infer<typeof ComputerList>;

// Only the local desktop holds a client. A remote request cannot select a second computer.
export const ComputersApi = {
  methods: {
    checked: { input: z.strictObject({ ...host, commandId: z.uuid() }), output: done },
    download: {
      input: z.strictObject({ ...host, taskId: id, path: id }),
      output: z.object({ saved: z.boolean() }),
    },
    movePlan: { input: z.strictObject({ ...host, taskId: id }), output: MovePlan },
    moveStart: {
      input: z.strictObject({
        planId: z.uuid(),
        paths: z.array(id),
        agentId: id,
        summary: z.string(),
      }),
      output: Transfer,
    },
    reconcile: {
      input: z.strictObject({ taskId: id, cancel: z.boolean() }),
      output: z.object({ transfer: Transfer.optional() }),
    },
    pause: { input: z.strictObject({ taskId: id }), output: done },
    automatic: { input: z.strictObject({ enabled: z.boolean() }), output: done },
    overview: { input: none, output: ComputerList },
    connect: {
      input: z.strictObject({
        invite: id.max(2048),
        ssh: id.max(128).optional(),
        name: RemoteApi.methods.rename.input.shape.name,
      }),
      output: Computer,
    },
    refresh: { input: z.strictObject(host), output: Computer },
    edit: { input: ComputerSettings, output: done },
    forget: { input: z.strictObject(host), output: z.object({ revoked: z.boolean() }) },
    controller: { input: z.strictObject({ enabled: z.boolean() }), output: done },
    visit: {
      input: z.strictObject({
        ...host,
        call: RemoteCall.refine((c) =>
          [
            "conversation",
            "changes",
            "diff",
            "answer",
            "approve",
            "send",
            "stop",
            "receipt",
            "search",
            "projects",
            "capacity",
            "create",
            "upload",
            "files",
            "file",
            "preview",
            "terminal",
            "download",
            "preferences",
          ].includes(c.type),
        ),
      }),
      output: RemoteReply,
    },
  },
  events: z.union([z.strictObject({ type: z.literal("changed") }), MoveProgress]),
} satisfies ServiceDef;
