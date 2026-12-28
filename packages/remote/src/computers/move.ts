import { randomUUID } from "node:crypto";
import { type FileHandle, mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  type Computer,
  type ComputersApi,
  type Handlers,
  Manifest,
  type MovePlan,
  type MoveProgress,
  type RemoteCall,
  type RemoteReply,
  remoteChunk,
  ServiceError,
  type Task,
  type Transfer,
  type TransferAction,
} from "@olivercode/contracts";
import type { Engine } from "../../../engine/src/index.ts";
import { digest } from "../devices.ts";
import { clean } from "../project.ts";
import { inspectFile, inventory } from "./inventory.ts";

export interface Source {
  engine: Pick<Engine, "moveSource" | "moveRecord" | "git">;
  before: (task: Task) => Promise<void>;
}
type MoveHandlers = Pick<
  Handlers<typeof ComputersApi>,
  "movePlan" | "moveStart" | "reconcile" | "pause"
>;
function fail(code: string): never {
  throw new ServiceError(code);
}
function available(p: Computer) {
  const g = p.grant;
  if (p.status !== "online") fail("offline");
  if (
    !p.features.includes("transfer") ||
    !g ||
    g.taskIds ||
    !g.permissions.includes("transfer") ||
    !g.permissions.includes("compose") ||
    !g.permissions.includes("progress")
  )
    fail("forbidden");
  return g.deviceId;
}
async function backup(
  dir: string,
  m: Manifest,
  header: Buffer,
  file: FileHandle,
  signal: AbortSignal,
) {
  await file.writeFile(header, { signal });
  for (const item of m.files) {
    const current = await inspectFile(dir, item.path, signal, (part) =>
      file.writeFile(part, { signal }),
    );
    if (item.hash !== current.hash || item.size !== current.size) fail("source_changed");
  }
  await file.sync();
}
export function moves(
  source: Source | undefined,
  dataDir: string,
  host: (id: string) => Computer,
  visit: (hostId: string, c: RemoteCall) => Promise<RemoteReply>,
  emit: (v: MoveProgress) => void,
) {
  const plans = new Map<string, { task: Task; plan: MovePlan; hostId: string; deviceId: string }>();
  const running = new Map<string, AbortController>(),
    jobs = new Set<Promise<unknown>>();
  let closed = false;
  function run<T>(
    taskId: string,
    work: (ctx: Source, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (closed || !source) fail("desktop_only");
    if (running.has(taskId)) fail("task_busy");
    const control = new AbortController();
    running.set(taskId, control);
    const job = work(source, control.signal).finally(() => {
      running.delete(taskId);
      jobs.delete(job);
    });
    jobs.add(job);
    return job;
  }
  async function request(hostId: string, deviceId: string, step: TransferAction) {
    if (available(host(hostId)) !== deviceId) fail("unpaired");
    const r = await visit(hostId, { type: "transfer", step });
    if (r.type === "error") fail(r.code);
    if (r.type !== "transfer") fail("unavailable");
    if (r.cancelled && step.action !== "cancel") fail("cancelled");
    return r;
  }
  async function settle({ engine }: Source, taskId: string, record: Transfer, cancel = false) {
    const { hostId, deviceId, moveId } = record;
    const r = await request(hostId, deviceId, { action: cancel ? "cancel" : "commit", moveId });
    if (cancel && r.cancelled) {
      engine.moveRecord(taskId, moveId);
      return;
    }
    if (!r.taskId) fail("check_move");
    const transfer = { ...record, targetId: r.taskId };
    engine.moveRecord(taskId, moveId, transfer);
    return transfer;
  }
  const handlers: MoveHandlers = {
    async pause({ taskId }) {
      running.get(taskId)?.abort();
      return { ok: true };
    },
    async movePlan({ taskId, hostId }) {
      return run(taskId, async ({ engine, before }, signal) => {
        const deviceId = available(host(hostId));
        const { task, summary } = engine.moveSource(taskId);
        if (task.transfer) fail("check_move");
        await before(task);
        const { agents = [] } = await request(hostId, deviceId, { action: "agents" });
        if (!agents.length) fail("no_agent");
        const plan = {
          ...(await inventory(task.workDir, signal)),
          planId: randomUUID(),
          agents,
          title: clean(task.title),
          summary: clean(summary),
          agentId: task.agentId,
        };
        for (const [id, p] of plans)
          if (p.task.taskId === taskId || plans.size >= 4) plans.delete(id);
        plans.set(plan.planId, { task, plan, hostId, deviceId });
        return plan;
      });
    },
    async reconcile({ taskId, cancel }) {
      return run(taskId, async (ctx) => {
        const transfer = ctx.engine.moveSource(taskId).task.transfer;
        if (!transfer || transfer.targetId) return { transfer };
        return { transfer: await settle(ctx, taskId, transfer, cancel) };
      });
    },
    async moveStart({ planId, paths, summary, agentId }) {
      const { task, plan, hostId, deviceId } = plans.get(planId) ?? fail("stale");
      const { taskId, turnId, workDir } = task;
      return run(taskId, async (ctx, signal) => {
        const { engine, before } = ctx;
        if (available(host(hostId)) !== deviceId) fail("unpaired");
        const selected = new Set(paths);
        const files = plan.files.filter((f) => selected.has(f.path));
        if (files.length !== paths.length || !plan.agents.some((a) => a.agentId === agentId))
          fail("invalid");
        if (clean(summary) !== summary) fail("private_file");
        const locked = engine.moveSource(taskId, true);
        let decided = false;
        try {
          if (
            locked.task.turnId !== turnId ||
            locked.task.workDir !== workDir ||
            locked.task.updatedAt !== task.updatedAt
          )
            fail("source_changed");
          await before(locked.task);
          const manifest = Manifest.parse({
            version: 1,
            source: digest(JSON.stringify([taskId, task.updatedAt, hostId, deviceId])),
            turnId,
            agentId,
            title: plan.title,
            summary,
            git: plan.git,
            files,
          });
          const header = Buffer.from(JSON.stringify(manifest)),
            moveId = digest(header);
          const total = files.reduce((sum, item) => sum + item.size, header.length);
          const report = (stage: MoveProgress["stage"], sent: number) =>
            emit({ type: "moving", taskId, total, stage, sent });
          report("backup", 0);
          await engine.git.backup(task.projectDir);
          const dir = join(dataDir, "outgoing");
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const path = join(dir, randomUUID());
          const file = await open(path, "wx+", 0o600);
          let complete = false;
          try {
            await backup(workDir, manifest, header, file, signal);
            complete = true;
            signal.throwIfAborted();
            const start = await request(hostId, deviceId, {
              action: "begin",
              moveId,
              bytes: total,
              header: header.length,
            });
            let sent = start.offset;
            report("sending", sent);
            const buf = Buffer.allocUnsafe(remoteChunk);
            while (sent < total) {
              signal.throwIfAborted();
              const { bytesRead } = await file.read(
                buf,
                0,
                Math.min(remoteChunk, total - sent),
                sent,
              );
              if (!bytesRead) fail("source_changed");
              const r = await request(hostId, deviceId, {
                action: "chunk",
                moveId,
                offset: sent,
                data: buf.toString("base64", 0, bytesRead),
              });
              if (r.offset !== sent + bytesRead) fail("stale");
              sent = r.offset;
              report("sending", sent);
              if (sent < total) await wait(80, undefined, { signal });
            }
            report("prepare", sent);
            signal.throwIfAborted();
            await request(hostId, deviceId, { action: "prepare", moveId });
            await before(locked.task);
            for (const item of files)
              if ((await inspectFile(workDir, item.path, signal)).hash !== item.hash)
                fail("source_changed");
            signal.throwIfAborted();
            const record = { hostId, deviceId, name: host(hostId).name, moveId };
            engine.moveRecord(taskId, undefined, record);
            decided = true;
            report("commit", sent);
            const result = await settle(ctx, taskId, record);
            plans.delete(planId);
            return result ?? fail("check_move");
          } finally {
            await file.close();
            if (!complete || !decided) await rm(path, { force: true });
          }
        } catch (e) {
          if (decided) fail("check_move");
          if (signal.aborted) fail("paused");
          throw e;
        } finally {
          locked.release();
        }
      });
    },
  };
  return {
    handlers,
    async close() {
      closed = true;
      for (const active of running.values()) active.abort();
      await Promise.allSettled(jobs);
      plans.clear();
    },
  };
}
