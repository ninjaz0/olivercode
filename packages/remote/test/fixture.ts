import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import {
  Approval,
  type EngineEvent,
  type Entry,
  type Receipt,
  type RemotePermission,
  type RemoteTransport,
  remoteClient,
  remoteKey,
  Task,
} from "@olivercode/contracts";
import { Devices } from "../src/devices.ts";
import { type Backend, protocol } from "../src/protocol.ts";

export function fixture(t: TestContext) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-remote-")));
  const file = join(dir, "state.sqlite");
  let now = Date.now();
  const devices = new Devices(
    file,
    () => {},
    () => now,
  );
  const task = Task.parse({
    taskId: "demo",
    title: "核对进度",
    state: "awaiting_approval",
    projectDir: dir,
    workDir: dir,
    agentId: "test",
    turnId: "turn",
    createdAt: 1,
    updatedAt: 1,
    quota: { kind: "unknown" },
    sessionId: "private",
  });
  const approval = Approval.parse({
    title: "看一下状态",
    requestId: "read",
    status: "pending",
    command: "git status",
    detailsMissing: false,
    options: [
      { optionId: "yes", kind: "allow_once", name: "允许" },
      { optionId: "remember", kind: "allow_always", name: "总是允许" },
      { optionId: "no", kind: "reject_once", name: "拒绝" },
    ],
  });
  const entries: Entry[] = [
    { kind: "approval", entryId: "card", taskId: "demo", turnId: "turn", at: 2, approval },
  ];
  const receipts = new Map<string, Receipt>();
  const listeners = new Set<(e: EngineEvent) => void>();
  const backend: Backend = {
    version: "0.1.0",
    beforeFiles: async () => {},
    beforeWrite: async () => {},
    engine: {
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      readReceipt: (id) => receipts.get(id),
      async request(call) {
        if (call.type === "tasks")
          return { type: "tasks", tasks: [task, { ...task, taskId: "hidden", sideOf: "demo" }] };
        if (call.type === "conversation")
          return { type: "conversation", turns: [], entries, queue: [], task };
        if (
          call.type === "approve" ||
          call.type === "answer" ||
          call.type === "send" ||
          call.type === "create"
        ) {
          const r: Receipt = { type: "receipt", commandId: call.commandId, status: "done" };
          receipts.set(call.commandId, r);
          if (call.type === "approve") approval.status = "answered";
          return r;
        }
        throw new Error("unexpected");
      },
    },
  };
  const dispatch = protocol(devices, backend);
  const send: RemoteTransport = async (message) => {
    const c = new AbortController();
    try {
      return await dispatch(message, c);
    } finally {
      c.abort();
    }
  };
  const hostId = devices.profile.hostId;
  const invite = () => devices.issue("test").url.split(".").at(-1) ?? "";
  async function client(transport: RemoteTransport = send) {
    return remoteClient(transport, await remoteKey(), hostId);
  }
  async function pair(
    permissions: RemotePermission[] = ["progress", "details"],
    transport?: RemoteTransport,
  ) {
    const c = await client(transport);
    const result = await c.request({ type: "pair", code: invite(), name: "手机", kind: "phone" });
    assert.equal(result.type, "pair");
    devices.decide({ requestId: result.request.requestId, allow: true, permissions });
    return c;
  }
  // Windows cannot delete a file that is still open, so whatever uses the folder closes first.
  const closers: (() => unknown)[] = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    devices.clear();
    if (devices.db.isOpen) devices.db.close();
    rmSync(dir, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    defer: (close: () => unknown) => {
      closers.push(close);
    },
    backend,
    task,
    approval,
    entries,
    dir,
    file,
    devices,
    hostId,
    dispatch,
    send,
    pair,
    client,
    invite,
    receipts,
    listeners,
    advance(ms: number) {
      now += ms;
    },
  };
}
