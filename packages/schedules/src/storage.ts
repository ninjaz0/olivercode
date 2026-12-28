import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  id,
  Schedule,
  ScheduledDelivery,
  ScheduleRun,
  ServiceError,
  text,
  time,
} from "@olivercode/contracts";
import { z } from "zod";
import { historyLimit } from "./timing.ts";

// A single replacement commits the timer cursor, the history and the exact inputs
// needed to retry a send. A pending command freezes edits until the engine replies.
const record = z.strictObject({
  version: z.literal(1),
  schedule: Schedule,
  day: z.int().optional(),
  lastDueAt: time.optional(),
  runs: z.array(ScheduleRun).max(historyLimit),
  approved: z.strictObject({ command: id, projectDir: id, folderId: id }).optional(),
  checking: id.optional(),
  queued: z.array(id).max(historyLimit).optional(),
  enqueue: z
    .strictObject({
      text,
      taskId: id,
      targetTurnId: id,
      when: z.enum(["next_turn", "next_step"]),
      scheduled: ScheduledDelivery,
    })
    .optional(),
  active: z
    .strictObject({
      runId: id,
      taskId: id,
      turnId: id.optional(),
      pending: z
        .discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("create"), text, seedId: id.optional() }),
          z.strictObject({
            kind: z.literal("send"),
            text,
            previous: id,
            scheduled: ScheduledDelivery.optional(),
          }),
        ])
        .optional(),
    })
    .optional(),
  removed: z.strictObject({ undoId: id, at: time }).optional(),
});
export type RecordData = z.infer<typeof record>;
export type Active = NonNullable<RecordData["active"]>;

const namePattern = /^([0-9a-f-]{36})\.json$/;
const storageError = () => new ServiceError("schedule_io");
const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

async function replace(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= 3 || !["EPERM", "EACCES", "EBUSY"].includes(code(error) ?? "")) throw error;
      await delay(30 * (attempt + 1));
    }
  }
}

async function atomic(path: string, contents: string) {
  const folder = dirname(path);
  const temp = join(folder, `.oc-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o600, flush: true });
    await replace(temp, path);
    if (process.platform !== "win32") {
      const handle = await open(folder, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}

export async function saveRecord(dir: string, data: RecordData) {
  try {
    await atomic(
      join(dir, `${z.uuid().parse(data.schedule.scheduleId)}.json`),
      JSON.stringify(data),
    );
  } catch {
    throw storageError();
  }
}

async function files(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw storageError();
  return (await readdir(dir)).filter((file) => namePattern.test(file));
}

async function read(dir: string, file: string) {
  const path = join(dir, file);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1) throw storageError();
  const bytes = await readFile(path);
  try {
    const data = record.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    const { schedule, active, runs } = data;
    if (!z.uuid().safeParse(schedule.scheduleId).success || file !== `${schedule.scheduleId}.json`)
      return;
    if (runs.some((r) => r.scheduleId !== schedule.scheduleId)) return;
    if (
      active &&
      !runs.some(
        (r) =>
          r.runId === active.runId &&
          r.taskId === active.taskId &&
          (r.state === "running" || r.state === "waiting"),
      )
    )
      return;
    if (active?.pending?.kind === "send" && active.taskId !== schedule.taskId) return;
    if (
      data.enqueue &&
      (data.enqueue.taskId !== schedule.taskId ||
        !runs.some((r) => r.runId === data.enqueue?.scheduled.runId))
    )
      return;
    if (
      data.queued?.some((id) => !runs.some((r) => r.runId === id && r.taskId === schedule.taskId))
    )
      return;
    if (schedule.enabled && schedule.nextAt === undefined) return;
    schedule.lastRun = runs[0];
    return data;
  } catch {
    return;
  }
}

// Called during the engine's orphan sweep, *before* normal scheduler startup.
export async function pendingSeeds(dir: string) {
  const seeds = new Set<string>();
  for (const file of await files(dir)) {
    const pending = (await read(dir, file))?.active?.pending;
    if (pending?.kind === "create" && pending.seedId) seeds.add(pending.seedId);
  }
  return seeds;
}

export async function loadRecords(dir: string, now: number) {
  try {
    const records = new Map<string, RecordData>();
    let damaged = 0;
    const names = await files(dir);
    for (let i = 0; i < names.length; i += 8) {
      await Promise.all(
        names.slice(i, i + 8).map(async (file) => {
          const data = await read(dir, file);
          const path = join(dir, file);
          if (!data) {
            await replace(path, `${path}.bad-${randomUUID()}`);
            damaged++;
          } else if (data.removed && now - data.removed.at >= 86400000) {
            await rm(path);
          } else {
            records.set(data.schedule.scheduleId, data);
          }
        }),
      );
    }
    return { records, damaged };
  } catch {
    throw storageError();
  }
}
